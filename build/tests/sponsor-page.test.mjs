// Runs the sponsor page's script the way a phone does, so a load-time error (a blank page) fails the build.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const html = fs.readFileSync(path.join(import.meta.dirname, '..', 'sponsor.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

test('sponsor page draws its form', () => {
  const els = {};
  const el = () => ({ innerHTML: '', addEventListener() {}, querySelector: () => ({ isConnected: false }) });
  const document = { getElementById: id => (els[id] ??= el()) };
  const src = script.replace('/*CHECKIN*/""', '"https://example.test/exec"')
    .replace('/*EVENTS*/[]', '[{"id":"m202702","name":"February 2027 luncheon","when":"","end":""}]');
  vm.runInNewContext(src, { document, setTimeout, Image: class {} });
  assert.match(els.v.innerHTML, /<form id="f"/);
  assert.match(els.v.innerHTML, /choose up to 2/);
  assert.match(els.v.innerHTML, /February 2027 luncheon/);
});
