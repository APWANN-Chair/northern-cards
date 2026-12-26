import test from 'node:test';
import assert from 'node:assert/strict';
import { sponsorMonths, aliasFor, monthId } from '../months.mjs';
import { clean } from '../sponsors.mjs';
import { world } from './sponsors.test.mjs';

const EV = [
  { id: 'D', name: 'December Luncheon', when: 'Thu, Dec 17', start: '2026-12-17T19:30:00Z', end: '2026-12-17T21:00:00Z' },
  { id: 'J', name: 'January Luncheon', when: 'Thu, Jan 21', start: '2027-01-21T19:30:00Z', end: '2027-01-21T21:15:00Z' },
];
const CFG = { fiscal_year_end: '2027-06-30', no_luncheon_months: [4, 8, 9] };
const NOW = new Date('2026-12-15T05:00:00Z');

test('months: Square events, then a placeholder for each later month to June, skipping April', () => {
  const m = sponsorMonths(EV, CFG, NOW);
  assert.deepEqual(m.map(x => x.id), ['D', 'J', 'm202702', 'm202703', 'm202705', 'm202706']);
  assert.equal(m[2].name, 'February 2027 luncheon');
});

test('months: a month with a Square event gets no placeholder; past events and a new FY end are handled', () => {
  const feb = { id: 'F', name: 'Feb', when: 'Thu, Feb 18', start: '2027-02-18T19:30:00Z', end: '2027-02-18T21:00:00Z' };
  assert.ok(!sponsorMonths([...EV, feb], CFG, NOW).some(x => x.id === 'm202702'));
  assert.ok(!sponsorMonths(EV, CFG, new Date('2026-12-20T05:00:00Z')).some(x => x.id === 'D'));
  assert.equal(sponsorMonths(EV, { ...CFG, fiscal_year_end: '2027-12-31' }, NOW).at(-1).id, 'm202712');
});

test('months: a luncheon that is over is not offered again, and six luncheons are always ahead', () => {
  const ids = (events, now, cfg = CFG) => sponsorMonths(events, cfg, new Date(now)).map(x => x.id);
  // December is over and gone from Square: it stays gone, and July is added past the fiscal year end.
  assert.deepEqual(ids([EV[1]], '2026-12-26T17:00:00Z'), ['J', 'm202702', 'm202703', 'm202705', 'm202706', 'm202707']);
  assert.deepEqual(ids([], '2027-01-22T17:00:00Z'), ['m202702', 'm202703', 'm202705', 'm202706', 'm202707', 'm202710']);
  // Still six when fiscal_year_end is missing or was not updated.
  assert.equal(ids([], '2027-07-20T17:00:00Z').length, 6);
  assert.equal(ids([], '2027-07-20T17:00:00Z', {}).length, 6);
  assert.deepEqual(ids([], '2027-07-20T17:00:00Z', { no_luncheon_months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }), []);
});

test('months: sponsors who signed up under a placeholder are matched to the real event', () => {
  assert.equal(monthId('2027-04-15T19:30:00Z'), 'm202704');
  assert.deepEqual(aliasFor(EV), { D: 'm202612', J: 'm202701' });
  assert.deepEqual(clean({ m202701: ['Early Co'], J: ['Ray Eng'] }, ['J'], aliasFor(EV)), { J: ['Ray Eng', 'Early Co'] });
});

test('sponsor inquiry: two luncheons make two rows; three are refused; none is one blank row', () => {
  const w = world();
  const base = { op: 'sp-inquire', name: 'Pat Ray', company: 'Ray Engineering', email: 'pat@ray.com' };
  assert.deepEqual(w.post({ ...base, eventIds: ['m202703', 'm202705'], eventNames: ['March 2027 luncheon', 'May 2027 luncheon'] }), { ok: true });
  assert.deepEqual(w.rows().slice(1).map(r => [r[5], r[6], r[7]]), [['March 2027 luncheon', 'm202703', 'Inquiry'], ['May 2027 luncheon', 'm202705', 'Inquiry']]);
  assert.equal(w.log.sent.length, 1, 'one email for the inquiry');
  const x = world();
  assert.deepEqual(x.post({ ...base, eventIds: ['a', 'b', 'c'], eventNames: ['A', 'B', 'C'] }), { ok: false, error: 'months' });
  assert.equal(x.rows().length, 0);
  const y = world();
  y.post({ ...base, eventIds: [], eventNames: [] });
  assert.equal(y.rows().length, 2);
});
