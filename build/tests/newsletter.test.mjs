import test from 'node:test';
import assert from 'node:assert/strict';
import { loadGs } from './fakes.mjs';

test('the retired Sheet newsletter only points to the board Email tab: no drafts, no mail, no member reads', () => {
  const items = [], alerts = [];
  const menu = { addItem(label, fn) { items.push(fn); return menu; }, addToUi() {} };
  const ui = { createMenu: () => menu, alert: (...a) => alerts.push(a.join(' ')), ButtonSet: { OK: 'OK' } };
  // Only getUi exists here, so touching the Sheet, Gmail or Drive would throw.
  const gs = loadGs(['newsletter.gs'], { SpreadsheetApp: { getUi: () => ui } });
  gs.onOpen();
  assert.deepEqual(items, ['nlMoved']);
  gs[items[0]]();
  assert.match(alerts[0], /https:\/\/apwann\.org\/board\/#email/);
  assert.match(alerts[0], /keep the Newsletter tab/);
});
