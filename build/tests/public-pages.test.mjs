// The public pages: registration not open, venue name, Save contact files, and the forms' fields and messages.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { placeText } from '../place.mjs';

const BUILD = path.resolve(import.meta.dirname, '..');
const read = f => fs.readFileSync(path.join(BUILD, f), 'utf8');
const script = html => html.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/)[1];
const HOUR = 3600e3, iso = h => new Date(Date.now() + h * HOUR).toISOString();
const ev = (id, from, to) => ({ id, name: id + ' Luncheon', start: iso(from), end: iso(to), when: 'Thu, Jan 21 · 11:30 AM', where: 'Atlantis', url: 'https://sq.test/' + id, ics: 'events/' + id + '.ics' });

function home(events) {
  const els = {};
  const el = id => (els[id] ??= { hidden: true, innerHTML: '', href: '', dataset: {}, addEventListener() {}, querySelector: () => null });
  const src = script(read('template.html')).replace('/*EVENTS*/[]', JSON.stringify(events));
  vm.runInNewContext(src, {
    document: { querySelector: s => el(s.replace('#', '')), querySelectorAll: () => [], body: { dataset: {} }, addEventListener() {}, title: '' },
    window: {}, location: { hash: '', protocol: 'file:', href: 'https://x.test/' }, navigator: { userAgent: '', onLine: false }, localStorage: { getItem: () => null, setItem() {} },
    addEventListener() {}, setTimeout, setInterval() {}, history: {}, URL, Intl, Date,
  });
  return els;
}

test('landing page: no luncheon listed says registration is not open and offers the listserv', () => {
  const e = home([]);
  assert.equal(e['home-ev'].hidden, false);
  assert.match(e['home-ev'].innerHTML, /Registration is not open yet[\s\S]*href="join\/"/);
  assert.equal(e.ev.hidden, true);
  assert.equal(e['hero-reg'].href, 'register/');
});

test('landing page: once a luncheon has started its Register button is gone, and the next one is offered if listed', () => {
  const up = home([ev('A', 5, 7)]);
  assert.match(up['home-ev'].innerHTML, /https:\/\/sq\.test\/A"[^>]*>Register</);
  assert.equal(up['hero-reg'].href, 'https://sq.test/A');
  const live = home([ev('A', -1, 1)]);
  assert.match(live['home-ev'].innerHTML, /Happening now/);
  assert.doesNotMatch(live['home-ev'].innerHTML, /sq\.test/);
  assert.equal(live['hero-reg'].href, 'register/');
  assert.equal(live.regq.hidden, true);
  const both = home([ev('A', -1, 1), ev('B', 500, 502)]);
  assert.match(both['home-ev'].innerHTML, /A Luncheon[\s\S]*sq\.test\/B"[^>]*>Register for Thu, Jan 21</);
  assert.equal(both['hero-reg'].href, 'https://sq.test/B');
});

test('register page: says registration is not open yet when nothing is listed', () => {
  const m = { innerHTML: '' };
  vm.runInNewContext(script(read('register.html')).replace('/*SITE*/""', '"https://sq.test"'), { document: { getElementById: () => m }, setTimeout, location: {}, Image: class {} });
  assert.match(m.innerHTML, /Registration is not open yet[\s\S]*\.\.\/join\//);
});

test('the venue name goes in front of the street address, once', () => {
  const named = placeText('3800 South Virginia Street, Reno, NV 89502');
  assert.equal(named, 'Atlantis Casino Resort Spa, 3800 South Virginia Street, Reno, NV 89502');
  assert.equal(placeText(named), named);
  assert.match(read('build.mjs'), /where: placeText\(where\), url/);
});

test('each officer card has a Save contact file, kept for offline use', () => {
  assert.match(read('template.html'), /href="contacts\/\$\{esc\(m\.slug\)\}\.vcf"/);
  const b = read('build.mjs');
  assert.match(b, /writeIfChanged\('contacts\/' \+ o\.slug \+ '\.vcf'/);
  assert.match(b, /const core = .*'contacts\/' \+ o\.slug/);
  assert.ok(b.indexOf("writeIfChanged('contacts/") < b.indexOf('const core ='), 'written before the version is worked out');
});

test('forms: messages are announced and every field a message points to exists', () => {
  for (const f of ['join', 'sponsor', 'speak', 'feedback', 'pdh', 'sponsor-logo']) {
    const html = read(f + '.html');
    assert.doesNotMatch(html, /<p id="m">/, f);
    assert.match(html, /<p id="m" role="status">/, f);
    assert.match(html, /toTop\(\)/, f);
    for (const m of html.matchAll(/mark\(f,\{([^}]+)\}/g)) for (const id of m[1].matchAll(/:'(\w+)'/g)) assert.ok(html.includes('id="' + id[1] + '"'), f + ' has ' + id[1]);
  }
});

test('join page: a link used before gets a calm page, an expired one the form with a reason', async () => {
  const run = async (search, answer) => {
    const els = {}, h1 = { focus() { h1.focused = true; } };
    const el = id => ({ id, innerHTML: '', className: '', addEventListener() {}, querySelector: () => (id === 'v' ? h1 : { isConnected: false }), querySelectorAll: () => [] });
    vm.runInNewContext(script(read('join.html')).replace('/*CHECKIN*/""', '"https://gs.test/exec"'), {
      document: { getElementById: id => (els[id] ??= el(id)) }, location: { search, pathname: '/join/' }, history: { replaceState() {} },
      URLSearchParams, setTimeout, Image: class {}, fetch: async () => ({ json: async () => answer }),
    });
    await new Promise(r => setTimeout(r, 10));
    return { html: els.v.innerHTML, focused: !!h1.focused };
  };
  const joined = await run('?confirm=abc', { ok: false, error: 'link' });
  assert.match(joined.html, /you are on the listserv and there is nothing more to do/);
  assert.doesNotMatch(joined.html, /msg err|<form/);
  assert.ok(joined.focused);
  assert.match((await run('?bye=abc', { ok: false, error: 'link' })).html, /you are off the listserv/);
  const old = await run('?confirm=abc', { ok: false, error: 'expired' });
  assert.match(old.html, /msg err">This link has expired[\s\S]*<form/);
});
