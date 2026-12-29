// Walk-ins added on the board's Attendees tab: kept in the Attendees tab of the Sheet beside the Square registrations.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CK_HEAD, RO_HEAD } from '../src/constants.js';
import { RosterLock } from '../src/roster-lock.js';
import { createMemoryKV, createMockSheets } from './helpers.mjs';

const ID = 'WALK-abc123xyz';
const setup = () => {
  const sheets = createMockSheets({
    'checkin!Attendees': [RO_HEAD, [1, 'January Luncheon', 'Jan 21', 'Ann Lee', '', 1, 'Lunch', '', '', 'ann@x.test', '', '2027-01-02T00:00:00Z', '', '', '', 'ORDER1-1', 'E1']],
    'checkin!Check-ins': [CK_HEAD],
  });
  const env = { CHECKIN_SHEET_ID: 'checkin', MEMBERS_SHEET_ID: 'm', SPONSORS_SHEET_ID: 's', SPEAKERS_SHEET_ID: 'k', APWA_KV: createMemoryKV() };
  const lock = new RosterLock({}, env, { sheets });
  const run = async (op, payload) => (await lock.fetch(new Request('https://roster-lock/' + op, { method: 'POST', body: JSON.stringify({ op, ...payload }) }))).json();
  return { env, run, sheets, roster: () => sheets.sheets.get('checkin!Attendees').slice(1), checks: () => sheets.sheets.get('checkin!Check-ins').slice(1) };
};
const walk = (over = {}) => ({ event: 'E1', eventName: 'January Luncheon', id: ID, name: 'Bo Diaz', in: true, by: 'chair@x.test', at: '2027-01-21T19:40:00Z', walkIn: { name: 'Bo Diaz', email: 'Bo@X.test' }, ...over });

test('a walk-in gets a row with name and email, checked in, once even when sent twice', async () => {
  const { env, run, roster, checks } = setup();
  await env.APWA_KV.put('roster:E1', JSON.stringify({ id: 'E1', rows: [{ id: 'ORDER1-1', name: 'Ann Lee', paid: 'x' }] }));
  assert.equal((await run('checkin-set', { event: 'E1', changes: [walk()] })).checks[ID].in, true);
  await run('checkin-set', { event: 'E1', changes: [walk()] });
  assert.equal(roster().length, 2);
  assert.deepEqual(roster()[1], [2, 'January Luncheon', 'Jan 21', 'Bo Diaz', '', 1, 'Walk-in', '', '', 'bo@x.test', '', '2027-01-21T19:40:00.000Z', 'Yes', 'chair@x.test', '2027-01-21T19:40:00.000Z', ID, 'E1']);
  assert.equal(checks().length, 1);
  const kv = await env.APWA_KV.get('roster:E1', 'json');
  assert.deepEqual(kv.rows.map((r) => [r.id, r.name, r.paid]), [['ORDER1-1', 'Ann Lee', 'x'], [ID, 'Bo Diaz', undefined]]);
});

test('the hourly update from Square keeps walk-ins, their tick, and their place in the list phones read', async () => {
  const { env, run, roster } = setup();
  await run('checkin-set', { event: 'E1', changes: [walk()] });
  const events = [{ id: 'E1', name: 'January Luncheon', when: 'Jan 21', rows: [{ id: 'ORDER1-1', name: 'Ann Lee', created: '2027-01-02T00:00:00Z' }, { id: 'ORDER2-1', name: 'Cy', created: '2027-01-21T19:45:00Z' }] }];
  await run('roster-upsert', { events });
  await run('roster-upsert', { events });
  assert.deepEqual(roster().map((r) => [r[0], r[3], r[12]]), [[1, 'Ann Lee', ''], [2, 'Bo Diaz', 'Yes'], [3, 'Cy', '']]);
  assert.deepEqual((await env.APWA_KV.get('roster:E1', 'json')).rows.map((r) => r.id), ['ORDER1-1', ID, 'ORDER2-1']);
  await run('roster-upsert', { events: [{ ...events[0], rows: [] }], orderPrefix: 'ORDER2-' });
  assert.deepEqual(roster().map((r) => r[3]), ['Ann Lee', 'Bo Diaz'], 'a refund touches only its own order');
});

test('only a walk-in id with a name adds a row, and a formula stays text', async () => {
  const { run, roster } = setup();
  await run('checkin-set', { event: 'E1', changes: [walk({ id: 'ORDER9-1' }), walk({ walkIn: { name: '  ' } }), walk({ id: 'WALK-x' }), walk({ walkIn: undefined })] });
  assert.equal(roster().length, 1);
  await run('checkin-set', { event: 'E1', changes: [walk({ walkIn: { name: '=HYPERLINK("x")<b>', email: 'nope' } })] });
  assert.deepEqual([roster()[1][3], roster()[1][9]], ['\'=HYPERLINK("x") b', '']);
});
