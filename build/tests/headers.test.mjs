// _headers: what Cloudflare adds to every page. A page may only load from addresses the policy names.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const lines = read('_headers').split('\n').filter((l) => l && !l.startsWith('#'));
const header = (name) => lines.find((l) => l.startsWith('  ' + name + ': '))?.slice(name.length + 4);
const policy = (name) => Object.fromEntries(header(name).split('; ').map((d) => { const [k, ...v] = d.split(' '); return [k, v]; }));

test('the headers apply to every page, and other sites cannot put the pages in a frame', () => {
  assert.equal(lines[0], '/*');
  assert.ok(lines.slice(1).every((l) => /^  [A-Za-z-]+: \S/.test(l) && l.length <= 2000), 'Cloudflare drops a longer line');
  assert.equal(header('X-Content-Type-Options'), 'nosniff');
  assert.deepEqual(policy('Content-Security-Policy')['frame-ancestors'], ["'self'"]);
});

test('every script and stylesheet the pages load is allowed by the full policy', () => {
  const p = policy('Content-Security-Policy');
  assert.equal(header('Content-Security-Policy-Report-Only'), undefined, 'one policy, in force');
  assert.ok(p['script-src'].includes('https://static.cloudflareinsights.com'), 'the visitor counter Cloudflare adds to each page');
  const pages = ['index.html', ...['board', 'board/fancy', 'join', 'sponsor', 'feedback', 'speak', 'pdh', 'register'].map((n) => `${n}/index.html`)]
    .concat(fs.readdirSync(path.join(ROOT, 'build')).filter((n) => n.endsWith('.html')).map((n) => `build/${n}`));
  let seen = 0;
  for (const f of pages) {
    for (const [tag] of read(f).matchAll(/<(?:script|link|iframe|img)\b[^>]*>/g)) {
      const host = /\s(?:src|href)="(https:\/\/[^/"]+)/.exec(tag)?.[1];
      const kind = tag.startsWith('<script') ? 'script-src' : /rel="stylesheet"/.test(tag) ? 'style-src' : tag.startsWith('<iframe') ? 'frame-src' : tag.startsWith('<img') ? 'img-src' : '';
      if (!host || !kind) continue;
      seen++;
      assert.ok(p[kind].includes(host) || p[kind].includes('https:'), `${f} loads ${host}, which is missing from ${kind} in _headers`);
    }
  }
  assert.ok(seen >= 8, 'found the addresses to check');
});
