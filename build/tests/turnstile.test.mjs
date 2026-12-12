import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FakeSpreadsheet, makeServices, loadGs } from './fakes.mjs';
import { tsSitekey, withTurnstile, TS_API } from '../turnstile.mjs';

// Cloudflare Turnstile on the public forms: checkin.gs tsOk_ (server) and the page template substitution (build).
const SECRET = '0x4AAAAAAAtest-secret';
const KEY = '0x4AAAAAAAsitekeyAB';
function world(opts = {}) {
  const ss = new FakeSpreadsheet({ Members: [['Name', 'E-mail Address'], ['Bo Diaz', 'bo@x.com']] });
  const s = makeServices(ss, opts);
  const warned = [];
  s.g.console = { log() {}, warn: (...a) => warned.push(a.join(' ')) };
  const gs = loadGs(['checkin.gs'], s.g);
  const post = b => JSON.parse(gs.doPost({ postData: { contents: JSON.stringify({ el: 5000, ...b }) } }).s);   // el: the form was open 5 s
  const tab = n => (ss.getSheetByName(n) || { rows: [] }).rows;
  return { ss, log: s.log, post, tab, warned };
}
const secret = (o = {}) => ({ props: { TURNSTILE_SECRET: SECRET }, ...o });

// Each public form: the request, and how to tell whether it did anything (rows written or mail sent).
const FORMS = {
  join: { body: { op: 'ls-join', name: 'Ann Lee', email: 'ann@x.com' }, done: w => w.tab('Sign-ups').length > 1 && w.log.sent.length === 1 },
  leave: { body: { op: 'ls-leave', email: 'bo@x.com' }, done: w => w.tab('Sign-ups').length > 1 && w.log.sent.length === 1 },
  sponsor: { body: { op: 'sp-inquire', name: 'Pat Ray', company: 'Ray Eng', email: 'pat@ray.com' }, done: w => w.tab('Sponsors').length > 1 && w.log.sent.length === 1 },
  feedback: { body: { op: 'fb-send', eventId: 'EV1', eventName: 'Lunch', overall: 5 }, done: w => w.tab('Feedback').length > 1 },
};
const nothing = w => w.tab('Sign-ups').length <= 1 && w.tab('Sponsors').length <= 1 && w.tab('Feedback').length <= 1 && w.log.sent.length === 0;

for (const [form, f] of Object.entries(FORMS)) {
  test('turnstile ' + form + ': no TURNSTILE_SECRET, the form works without a token and Cloudflare is not asked', () => {
    const w = world();
    assert.deepEqual(w.post(f.body), { ok: true });
    assert.ok(f.done(w));
    assert.equal(w.log.siteverify, undefined);
  });

  test('turnstile ' + form + ': secret set and no token: error check, nothing written or mailed', () => {
    const w = world(secret());
    assert.deepEqual(w.post(f.body), { ok: false, error: 'check' });
    assert.ok(nothing(w));
    assert.equal(w.log.siteverify, undefined);
  });

  test('turnstile ' + form + ': secret and a good token: works; the secret and token were posted to siteverify', () => {
    const w = world(secret({ turnstile: 'ok' }));
    assert.deepEqual(w.post({ ...f.body, ts: 'tok-123' }), { ok: true });
    assert.ok(f.done(w));
    assert.equal(w.log.siteverify.length, 1);
    const v = w.log.siteverify[0];
    assert.equal(v.url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    assert.equal(v.method, 'post');
    assert.deepEqual(JSON.parse(JSON.stringify(v.payload)), { secret: SECRET, response: 'tok-123' });   // made in the script's own context
  });

  test('turnstile ' + form + ': a token Cloudflare rejects: error check, nothing written or mailed', () => {
    const w = world(secret({ turnstile: 'bad' }));
    const r = w.post({ ...f.body, ts: 'forged' });
    assert.deepEqual(r, { ok: false, error: 'check' });
    assert.ok(nothing(w));
    assert.doesNotMatch(JSON.stringify(r), /secret|0x4/);
  });

  for (const outage of ['down', 'http500']) test('turnstile ' + form + ': Cloudflare ' + outage + ': fails open (the form works) and warns, without the secret', () => {
    const w = world(secret({ turnstile: outage }));
    assert.deepEqual(w.post({ ...f.body, ts: 'tok-123' }), { ok: true });
    assert.ok(f.done(w));
    assert.equal(w.warned.length, 1);
    assert.doesNotMatch(w.warned[0], new RegExp(SECRET));
  });
}

test('turnstile: the bot checks still come first (a too-fast post is dropped quietly, Cloudflare not asked); long tokens are cut', () => {
  const w = world(secret());
  assert.deepEqual(w.post({ ...FORMS.join.body, ts: 'tok', el: 100 }), { ok: true });
  assert.ok(nothing(w));
  assert.equal(w.log.siteverify, undefined);
  w.post({ ...FORMS.feedback.body, ts: 'x'.repeat(5000) });
  assert.equal(w.log.siteverify[0].payload.response.length, 2048);
});

test('turnstile: confirm and leave links need no token', () => {
  const w = world();
  w.post(FORMS.join.body);
  const token = (w.log.sent[0].body.match(/confirm=([a-f0-9]{32})/) || [])[1];
  const x = world(secret());   // the secret is set now; the same pending row
  x.ss.insertSheet('Sign-ups').rows = w.tab('Sign-ups').map(r => r.slice());
  assert.deepEqual(x.post({ op: 'ls-confirm', token }), { ok: true, status: 'subscribed' });
  assert.equal(x.log.siteverify, undefined);
});

const PAGES = ['join.html', 'sponsor.html', 'feedback.html'].map(f => [f, fs.readFileSync(path.resolve(import.meta.dirname, '..', f), 'utf8')]);

test('pages: the Cloudflare script and the site key are in the built page only when turnstile_sitekey is set', () => {
  for (const [name, html] of PAGES) {
    assert.ok(html.includes('/*TS*/""'), name + ' has the /*TS*/ placeholder');
    assert.ok(html.includes('<!--TURNSTILE-->'), name + ' has the script placeholder');
    const off = withTurnstile(html, '');
    assert.doesNotMatch(off, /challenges\.cloudflare\.com/, name + ': no Cloudflare script when off');
    assert.match(off, /const TS="";/);
    const on = withTurnstile(html, KEY);
    assert.ok(on.includes('<script src="' + TS_API + '" async defer></script>'), name + ': api.js loaded');
    assert.equal(TS_API, 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');
    assert.ok(on.includes('const TS="' + KEY + '";'), name + ': key injected');
    assert.ok(!on.includes('/*TS*/') && !on.includes('<!--TURNSTILE-->'));
  }
});

test('pages: each form renders a widget with its action, sends the token as ts, and resets after each reply', () => {
  const actions = { 'join.html': ["'join'", "'leave'"], 'sponsor.html': ["'sponsor'"], 'feedback.html': ["'feedback'"] };
  for (const [name, html] of PAGES) {
    for (const a of actions[name]) assert.ok(html.includes(a), name + ' action ' + a);
    assert.match(html, /appearance:'interaction-only','refresh-expired':'auto'/);
    assert.match(html, /\.ts=tk/);
    assert.match(html, /check:'The spam check has not finished yet/);
    assert.ok((html.match(/tsReset\(\)/g) || []).length >= 2, name + ' resets after replies and network errors');
  }
});

test('officers.yml turnstile_sitekey: empty or a plausible key; anything else stops the build', () => {
  assert.equal(tsSitekey(''), '');
  assert.equal(tsSitekey(undefined), '');
  assert.equal(tsSitekey(' ' + KEY + ' '), KEY);
  assert.throws(() => tsSitekey('short'), /turnstile_sitekey/);
  assert.throws(() => tsSitekey('0x4AAAA"></script><script>alert(1)'), /turnstile_sitekey/);
});
