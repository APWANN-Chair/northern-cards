import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FakeSpreadsheet, makeServices, loadGs } from './fakes.mjs';

const FB = ['Received', 'Event ID', 'Luncheon', 'Overall', 'Speaker/topic', 'Comment', 'Topics wanted', 'Name', 'Email'];
const C = Object.fromEntries(FB.map((h, i) => [h, i]));
function world(opts = {}) {
  const ss = new FakeSpreadsheet({});
  const s = makeServices(ss, opts);
  const gs = loadGs(['checkin.gs'], s.g);
  const post = b => JSON.parse(gs.doPost({ postData: { contents: JSON.stringify({ el: 5000, ...b }) } }).s);   // el: the form was open 5 s
  return { ss, gs, s, log: s.log, post, rows: () => (ss.getSheetByName('Feedback') || { rows: [] }).rows };
}
const fb = (o = {}) => Object.assign({ op: 'fb-send', eventId: 'EV1', eventName: 'November Luncheon', overall: 5, speaker: '4', comment: 'Great talk', topics: 'Stormwater', name: '', email: '' }, o);

test('feedback: a row on Feedback, a summary tab, no email sent, no passphrase needed', () => {
  const w = world();
  assert.deepEqual(w.post(fb()), { ok: true });
  assert.deepEqual(w.rows()[0], FB);
  const r = w.rows()[1];
  assert.equal(Object.prototype.toString.call(r[C.Received]), '[object Date]');
  assert.deepEqual(r.slice(1), ['EV1', 'November Luncheon', 5, 4, 'Great talk', 'Stormwater', '', '']);
  assert.equal(w.log.sent.length, 0);
  const sum = w.ss.getSheetByName('Feedback summary');
  assert.ok(sum, 'summary tab created');
  assert.match(String(sum.rows[0][0]), /^=QUERY\(Feedback!/);
});

test('feedback: a response with an email tells the chair; a mail failure or the daily cap never loses the response', () => {
  const w = world();
  w.post(fb({ name: 'Ann Lee' }));
  assert.equal(w.log.sent.length, 0, 'a name alone sends nothing');
  assert.deepEqual(w.post(fb({ name: 'Ann Lee', email: 'Ann@X.com' })), { ok: true });
  const m = w.log.sent[0];
  assert.deepEqual([m.to, m.cc, m.replyTo, m.subject], ['apwann.chair@gmail.com', 'apwann.admin@gmail.com', 'ann@x.com', 'Luncheon feedback from Ann Lee']);
  assert.match(m.body, /November Luncheon[^]*5\/5[^]*Great talk[^]*Stormwater[^]*\/board\/#feedback/);
  for (let i = 0; i < 25; i++) w.post(fb({ email: 'ann@x.com' }));
  assert.equal(w.log.sent.length, 20);
  assert.equal(w.rows().length, 28);
  const x = world();
  x.s.g.MailApp.sendEmail = () => { throw new Error('quota'); };
  assert.deepEqual(x.post(fb({ email: 'ann@x.com' })), { ok: true });
  assert.equal(x.rows().length, 2);
});

test('feedback: overall rating 1-5 is required; speaker rating optional; bad values refused', () => {
  const w = world();
  assert.deepEqual(w.post(fb({ overall: '' })), { ok: false, error: 'rating' });
  assert.deepEqual(w.post(fb({ overall: 6 })), { ok: false, error: 'rating' });
  assert.deepEqual(w.post(fb({ overall: 2.5 })), { ok: false, error: 'rating' });
  assert.deepEqual(w.post(fb({ speaker: 9 })), { ok: false, error: 'rating' });
  assert.deepEqual(w.post(fb({ speaker: '' })), { ok: true });
  assert.equal(w.rows()[1][C['Speaker/topic']], '');
  assert.deepEqual(w.post(fb({ email: 'not-an-email' })), { ok: false, error: 'email' });
  assert.deepEqual(w.post(fb({ email: 'Ann@X.com', name: 'Ann' })), { ok: true });
  assert.equal(w.rows()[2][C.Email], 'ann@x.com');
});

test('feedback: text is cleaned (no formulas, no markup, length-limited); bots dropped; daily cap', () => {
  const w = world();
  w.post(fb({ comment: '=HYPERLINK("x")<b>' + 'a'.repeat(3000), topics: '+cmd', eventName: '@x' }));
  const r = w.rows()[1];
  assert.equal(r[C.Comment][0], "'"); assert.doesNotMatch(r[C.Comment], /[<>]/); assert.ok(r[C.Comment].length <= 1001);
  assert.equal(r[C['Topics wanted']][0], "'"); assert.equal(r[C.Luncheon][0], "'");
  assert.deepEqual(w.post(fb({ website: 'spam' })), { ok: true });
  assert.equal(w.rows().length, 2);
  const x = world();
  for (let i = 0; i < 305; i++) x.post(fb());
  assert.equal(x.rows().length, 301);
  assert.deepEqual(x.post(fb()), { ok: false, error: 'busy' });
});

test('feedback: Event ID keeps only letters and digits; too-fast posts dropped quietly', () => {
  const w = world();
  w.post(fb({ eventId: '+HYPERLINK("x")' }));
  assert.equal(w.rows()[1][C['Event ID']], 'HYPERLINKx');
  assert.deepEqual(w.post(fb({ el: 100 })), { ok: true });
  assert.equal(w.rows().length, 2);
});

test('feedback: board, website and other topics need a comment, take no rating, and are marked topic-<key>', () => {
  const w = world();
  assert.deepEqual(w.post(fb({ about: 'website', comment: ' ' })), { ok: false, error: 'comment' });
  assert.deepEqual(w.post(fb({ about: 'website', comment: 'Broken link', email: 'ann@x.com' })), { ok: true });
  assert.deepEqual(w.rows()[1].slice(1), ['topic-website', 'Website', '', '', 'Broken link', '', '', 'ann@x.com']);
  const m = w.log.sent[0];
  assert.equal(m.subject, 'Feedback (Website) from ann@x.com');
  assert.match(m.body, /About: Website\nComment: Broken link\nTo answer/);
  assert.doesNotMatch(m.body, /luncheon|Overall/i);
  for (const about of ['luncheon', 'nope', 'constructor', undefined]) {
    assert.deepEqual(w.post(fb({ about })), { ok: true });
    assert.equal(w.rows().at(-1)[C['Event ID']], 'EV1');
    assert.deepEqual(w.post(fb({ about, overall: '' })), { ok: false, error: 'rating' });
  }
});

test('feedback: the page, checkin.gs and the Worker offer the same topics', async () => {
  const { FB_TOPICS } = await import('../../worker/src/constants.js');
  const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  const about = new Function('return ' + /const ABOUT=(\[.*\]);/.exec(read('feedback.html'))[1])();
  const gs = new Function('return ' + /const FB_TOPICS = (\{.*\});/.exec(read('checkin.gs'))[1])();
  assert.deepEqual(gs, FB_TOPICS);
  assert.deepEqual(about.map(a => a[0]), ['luncheon', ...Object.keys(FB_TOPICS)]);
});
