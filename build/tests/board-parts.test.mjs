// The board page is put together from build/board/ (board-page.mjs): every file is used once, and none is missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { boardSource } from '../board-page.mjs';

test('board/: page.html names every script file exactly once, and nothing is left unfilled', () => {
  const dir = path.resolve(import.meta.dirname, '..', 'board');
  const named = [...fs.readFileSync(path.join(dir, 'page.html'), 'utf8').matchAll(/^\/\/@@ (.+)$/gm)].map(m => m[1]);
  assert.deepEqual([...named].sort(), fs.readdirSync(dir).filter(f => f !== 'page.html').sort());
  assert.doesNotMatch(boardSource(), /\/\/@@/);
  for (const f of named) assert.ok(boardSource().includes(fs.readFileSync(path.join(dir, f), 'utf8')), f);
});
