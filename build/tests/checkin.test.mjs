import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeSpreadsheet, makeServices, loadGs } from './fakes.mjs';

const CK_HEAD = ['Event ID', 'Event', 'Attendee ID', 'Name', 'Checked in', 'By', 'At', 'Updated'];
const setup = tabs => { const ss = new FakeSpreadsheet(tabs); const { g } = makeServices(ss); return { ss, gs: loadGs(['checkin.gs'], g) }; };

test('Check-ins header row put back above the data when deleted; first check-in kept', () => {
  const row = ['EV2', 'Jan', 'a1', 'Ann', true, 'Randy', new Date('2027-01-21T19:40:00Z'), new Date('2027-01-21T19:40:00Z')];
  const { ss, gs } = setup({ 'Check-ins': [row] });
  gs.sheet_('Check-ins', CK_HEAD);
  assert.deepEqual(ss.getSheetByName('Check-ins').rows, [CK_HEAD, row]);
});

test('the operations the Worker took over are gone, even with its key', () => {
  const { g } = makeServices(new FakeSpreadsheet({}), { props: { DRAFT_API_KEY: 'worker-key' } });
  const gs = loadGs(['checkin.gs'], g);
  for (const op of ['get', 'set', 'roster', 'sp-board', 'sp-status', 'fb-board']) {
    const r = gs.doPost({ postData: { contents: JSON.stringify({ op, key: 'worker-key', event: 'EV1' }) } });
    assert.deepEqual(JSON.parse(r.s), { ok: false, error: 'op' }, op);
  }
});
