import test from 'node:test';
import assert from 'node:assert/strict';
import { CK_HEAD, RO_HEAD, load } from './fixtures.mjs';

test('certificates: a guest seat is flagged, and an unnamed one does not take the buyer\'s name', () => {
  const { gs } = load({});
  const at = new Date('2026-12-17T19:30:00Z');
  const ck = [CK_HEAD, ['E', 'Dec', 'a+1', 'Pat Ray', true, 'R', at, at], ['E', 'Dec', 'a+2', 'Guest 2 of Ann Lee', true, 'R', at, at]];
  const ro = (id, name) => [1, 'Dec', '', name, '', 1, 'Member', '', 'Ann Lee', 'ann@x.com', '', '', '', '', '', id, 'E'];
  const rows = gs.certBuildRows_('E', ck, [RO_HEAD, ro('a+1', 'Pat Ray'), ro('a+2', 'Guest 2 of Ann Lee')]);
  assert.deepEqual(Array.from(rows, r => r.name), ['Pat Ray', '']);
  assert.match(rows[0].note, /bought by Ann Lee/);
});
