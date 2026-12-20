import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const BUILD = path.resolve(import.meta.dirname, '..');
const src = fs.readFileSync(path.join(BUILD, 'board.html'), 'utf8');
const cards = fs.readFileSync(path.join(BUILD, 'template.html'), 'utf8');
const builder = fs.readFileSync(path.join(BUILD, 'build.mjs'), 'utf8');

test('board page: tabs, passphrase from the cards, no data embedded, not indexed', () => {
  assert.match(src, /<meta name="robots" content="noindex">/);
  for (const t of ['Sponsors', 'Feedback', 'Attendees', 'Lock']) assert.ok(src.includes(t), t);
  assert.match(src, /const PASS='apwa-att-pass'/, 'shares the passphrase the Attendees tab remembers');
  for (const op of ["'sp-board'", "'sp-status'", "'fb-board'"]) assert.ok(src.includes(op), op);
  assert.doesNotMatch(src, /@[a-z0-9-]+\.(com|org|net)/i, 'no addresses in the page');
});

test('board page: the script parses and the check-in address is filled in by the build', () => {
  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1].replace('/*CHECKIN*/""', '"https://example.test/exec"');
  execFileSync(process.execPath, ['--check', '--input-type=commonjs'], { input: js });
  assert.ok(src.includes('/*CHECKIN*/""'), 'template has the placeholder');
});

test('board page: Attendees tab lives here, with the same storage keys and check-in ops as before', () => {
  assert.doesNotMatch(src, /\.\.\/#attendees/, 'no longer links to the cards');
  assert.match(src, /TABS=\['sponsors','feedback','attendees'\]/);
  assert.match(src, /fetch\('\.\.\/attendees\.enc\.json'/, 'reads the encrypted list from the site root');
  assert.match(src, /name:'PBKDF2'[\s\S]*name:'AES-GCM'/);
  // Keys kept from the cards so saved ticks, unsent offline ticks and settings survive the move.
  for (const k of ["'apwa-ck-q'", "'apwa-ck-name'", "'apwa-in-'", "'apwa-att-ev'", "'apwa-att-sort'", "'apwa-att-cut'"]) assert.ok(src.includes(k), k);
  assert.match(src, /op:'set',event:ev,changes:q/);
  assert.match(src, /op:'get',event:ev/);
  for (const id of ['acsv', 'aname', 'ae', 'aq', 'at', 'ao', 'ac', 'ad', 'an']) assert.ok(src.includes('id="' + id + '"'), id);
  assert.match(src, /serviceWorker\.register\('\.\.\/sw\.js'\)/, 'registers the site service worker for offline use');
});

test('cards page: no Attendees tab; old #attendees links forward to the board page', () => {
  assert.doesNotMatch(cards, /renderAttendees|attendees\.enc\.json|apwa-att-pass|\/\*CHECKIN\*\//);
  assert.doesNotMatch(cards, /data-s="attendees"/);
  assert.match(cards, /location\.hash==='#attendees'\)\{location\.replace\('board\/#attendees'\)/);
  assert.match(cards, /addEventListener\('hashchange',go\)/);
});

test('service worker saves board/ so the board page and old #attendees icons open offline', () => {
  assert.match(builder, /const core = \['\.\/', 'index\.html', 'board\/'/);
  assert.match(builder, /\.update\(boardPage\)/, 'a board page change makes a new service worker version');
});

test('board page: home-screen icon and web-app meta tags match the cards page', () => {
  assert.match(src, /<meta name="apple-mobile-web-app-capable" content="yes">/);
  assert.match(src, /<meta name="mobile-web-app-capable" content="yes">/);
  assert.match(src, /<meta name="apple-mobile-web-app-title" content="APWA Board">/);
  assert.match(src, /<link rel="apple-touch-icon" href="\.\.\/assets\/icon-board-180\.png">/);
  assert.match(src, /<link rel="icon" href="\.\.\/assets\/icon-board-180\.png">/);
});
