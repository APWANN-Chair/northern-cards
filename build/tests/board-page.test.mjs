import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const BUILD = path.resolve(import.meta.dirname, '..');
const src = fs.readFileSync(path.join(BUILD, 'board.html'), 'utf8');

test('board page: tabs, passphrase from the cards, no data embedded, not indexed', () => {
  assert.match(src, /<meta name="robots" content="noindex">/);
  for (const t of ['Sponsors', 'Feedback', 'Attendees', 'Lock']) assert.ok(src.includes(t), t);
  assert.match(src, /const PASS='apwa-att-pass'/, 'shares the passphrase the Attendees tab remembers');
  assert.match(src, /'sp-board'[\s\S]*'sp-status'[\s\S]*'fb-board'/);
  assert.doesNotMatch(src, /@[a-z0-9-]+\.(com|org|net)/i, 'no addresses in the page');
});

test('board page: the script parses and the check-in address is filled in by the build', () => {
  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1].replace('/*CHECKIN*/""', '"https://example.test/exec"');
  execFileSync(process.execPath, ['--check', '--input-type=commonjs'], { input: js });
  assert.ok(src.includes('/*CHECKIN*/""'), 'template has the placeholder');
});
