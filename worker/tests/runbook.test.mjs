import assert from 'node:assert/strict';
import test from 'node:test';
import { HC_HEAD, SHEET_HEADCOUNT } from '../src/constants.js';
import { createHandler } from '../src/index.js';
import { pacificNowParts, resolveOfficerEmails, runRunbookCrons } from '../src/runbook.js';
import { createMemoryKV, createMockSheets } from './helpers.mjs';

test('pacificNowParts resolves exact PST and PDT local dates, hours, minutes, and weekdays', () => {
  // PST (UTC-8): 2027-01-19T23:00:00Z -> 2027-01-19 15:00 Tue
  assert.deepEqual(pacificNowParts('2027-01-19T23:00:00Z'), {
    dateStr: '2027-01-19',
    hour: 15,
    minute: 0,
    weekday: 'Tue',
  });

  // PST midnight rollover: 2027-01-20T00:30:00Z -> 2027-01-19 16:30 Tue
  assert.deepEqual(pacificNowParts('2027-01-20T00:30:00Z'), {
    dateStr: '2027-01-19',
    hour: 16,
    minute: 30,
    weekday: 'Tue',
  });

  // PDT (UTC-7): 2026-06-15T22:00:00Z -> 2026-06-15 15:00 Mon
  assert.deepEqual(pacificNowParts('2026-06-15T22:00:00Z'), {
    dateStr: '2026-06-15',
    hour: 15,
    minute: 0,
    weekday: 'Mon',
  });

  // PDT: 2026-06-15T23:30:00Z -> 2026-06-15 16:30 Mon
  assert.deepEqual(pacificNowParts('2026-06-15T23:30:00Z'), {
    dateStr: '2026-06-15',
    hour: 16,
    minute: 30,
    weekday: 'Mon',
  });
});

test('runRunbookCrons fires due_3pm once across paired PST & PDT UTC timestamps, uses authoritative Sheet (bypassCache), and shifts for MLK Day', async () => {
  const kv = createMemoryKV();
  // Seed a STALE KV cache entry at revision 1 while Sheet has revision 3
  await kv.put('headcount:EVT_PST', JSON.stringify({
    eventId: 'EVT_PST',
    revision: 1,
    adjustments: [{ id: 'buffer', label: 'Stale', count: 0 }],
    notes: '',
    sentAt: null,
    sentBy: null,
  }));

  const sheets = createMockSheets({
    [`checkin!${SHEET_HEADCOUNT}`]: [
      HC_HEAD,
      ['EVT_PST', 'Jan 2027 Luncheon', '2027-01-21', '', 3, JSON.stringify([{ id: 'buffer', label: 'Buffer', count: 4 }]), '', '', ''],
      ['EVT_PDT', 'Jun 2026 Luncheon', '2026-06-18', '', 1, JSON.stringify([{ id: 'buffer', label: 'Buffer', count: 2 }]), '', '', ''],
    ],
    'checkin!Attendees': [
      ['Reg #', 'Event', 'Date', 'Attendee', 'Additional attendees', 'Seats', 'Ticket', 'Dietary', 'Bought by', 'Email', 'Phone', 'Registered', 'Checked in', 'By', 'At', 'Attendee ID', 'Event ID'],
      [1, 'Jan 2027 Luncheon', '2027-01-21', 'Alice', '', 1, 'Member', 'Vegan', '', 'a@nv.gov', '', '', '', '', '', 'o1-1', 'EVT_PST'],
      [2, 'Jun 2026 Luncheon', '2026-06-18', 'Bob', '', 1, 'Non-Member', '', '', 'b@nv.gov', '', '', '', '', '', 'o2-1', 'EVT_PDT'],
    ],
  });

  const env = {
    APWA_KV: kv,
    CHECKIN_SHEET_ID: 'checkin',
    CHAIR_EMAIL: 'chair@apwann.org',
    TREASURER_EMAIL: 'treasurer@apwann.org',
  };
  const events = [
    { id: 'EVT_PST', name: 'Jan 2027 Luncheon', date: '2027-01-21' },
    { id: 'EVT_PDT', name: 'Jun 2026 Luncheon', date: '2026-06-18' },
  ];
  const emails = [];
  const deps = {
    sheets,
    events,
    eventDetails: [],
    sendEmail: async (m) => emails.push(m),
  };

  // On MLK Day Mon 2027-01-18 at 3:00 PM PST -> due date shifted to Tue 2027-01-19, so NOTHING fires
  await runRunbookCrons(new Date('2027-01-18T23:00:00Z'), env, deps);
  assert.equal(emails.length, 0);

  // Paired PST cron: 22:00 UTC (2:00 PM PST) -> does NOT fire
  await runRunbookCrons(new Date('2027-01-19T22:00:00Z'), env, deps);
  assert.equal(emails.length, 0);

  // Paired PST cron: 23:00 UTC (3:00 PM PST) -> FIRES due_3pm with authoritative revision 3 (1 paid + 4 comp = 5)
  await runRunbookCrons(new Date('2027-01-19T23:00:00Z'), env, deps);
  assert.equal(emails.length, 1);
  assert.equal(emails[0].nudgeType, 'due_3pm');
  assert.equal(emails[0].to.includes('treasurer@apwann.org'), true);
  assert.equal(emails[0].to.includes('chair@apwann.org'), true);
  assert.equal(emails[0].revision, 3);
  assert.equal(emails[0].finalTotal, 5);
  assert.equal(emails[0].text.includes('https://apwann.org/board/#headcount'), true);
  assert.equal(emails[0].text.includes('Alice: Vegan'), true);

  // Re-running at 3:15 PM PST -> blocked by KV idempotency `runbook:EVT_PST:due_3pm`
  await runRunbookCrons(new Date('2027-01-19T23:15:00Z'), env, deps);
  assert.equal(emails.length, 1);

  // Paired PDT cron: 22:00 UTC (3:00 PM PDT on 2026-06-15) -> FIRES due_3pm once
  await runRunbookCrons(new Date('2026-06-15T22:00:00Z'), env, deps);
  assert.equal(emails.length, 2);
  assert.equal(emails[1].eventId, 'EVT_PDT');
  assert.equal(emails[1].finalTotal, 3);

  // Paired PDT cron: 23:00 UTC (4:00 PM PDT on 2026-06-15) -> does NOT fire due_3pm or due_430pm
  await runRunbookCrons(new Date('2026-06-15T23:00:00Z'), env, deps);
  assert.equal(emails.length, 2);
});

test('runRunbookCrons due_430pm stays silent and records idempotency when sentAt is set, and reminds Treasurer when unset', async () => {
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    [`checkin!${SHEET_HEADCOUNT}`]: [
      HC_HEAD,
      ['EVT_SENT', 'Sent Luncheon', '2027-01-21', '', 2, '[]', '', '2027-01-19T23:40:00Z', 'kelly@ges.com'],
      ['EVT_UNSENT', 'Unsent Luncheon', '2026-06-18', '', 1, '[]', '', '', ''],
    ],
    'checkin!Attendees': [['Reg #', 'Event', 'Date', 'Attendee', 'Additional attendees', 'Seats', 'Ticket', 'Dietary', 'Bought by', 'Email', 'Phone', 'Registered', 'Checked in', 'By', 'At', 'Attendee ID', 'Event ID']],
  });
  const env = {
    APWA_KV: kv,
    CHECKIN_SHEET_ID: 'checkin',
    CHAIR_EMAIL: 'chair@apwann.org',
    TREASURER_EMAIL: 'treasurer@apwann.org',
  };
  const events = [
    { id: 'EVT_SENT', name: 'Sent Luncheon', date: '2027-01-21' },
    { id: 'EVT_UNSENT', name: 'Unsent Luncheon', date: '2026-06-18' },
  ];
  const emails = [];
  const deps = { sheets, events, eventDetails: [], sendEmail: async (m) => emails.push(m) };

  // PST 4:30 PM (2027-01-20T00:30:00Z) for EVT_SENT (sentAt already set) -> SILENT + records idempotency
  const sentRes = await runRunbookCrons(new Date('2027-01-20T00:30:00Z'), env, deps);
  assert.equal(emails.length, 0);
  assert.equal(sentRes.triggered[0].status, 'already-sent');
  assert.equal(await kv.get('runbook:EVT_SENT:due_430pm') !== null, true);

  // PDT 4:30 PM (2026-06-15T23:30:00Z) for EVT_UNSENT (sentAt is null) -> sends reminder to Treasurer (CC Chair)
  await runRunbookCrons(new Date('2026-06-15T23:30:00Z'), env, deps);
  assert.equal(emails.length, 1);
  assert.equal(emails[0].nudgeType, 'due_430pm');
  assert.equal(emails[0].to, 'treasurer@apwann.org');
  assert.equal(emails[0].cc, 'chair@apwann.org');
  assert.equal(await kv.get('runbook:EVT_UNSENT:due_430pm') !== null, true);

  // Paired PDT second cron at 00:30 UTC (5:30 PM PDT) -> does NOT fire
  await runRunbookCrons(new Date('2026-06-16T00:30:00Z'), env, deps);
  assert.equal(emails.length, 1);
});

test('runRunbookCrons handles t14_audit and t1_wrapup, and scheduled() wires runRunbookCrons', async () => {
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    'sponsors!Sponsors': [
      ['Received', 'Company', 'Contact', 'Email', 'Phone', 'Luncheon', 'Event ID', 'Status', 'Amount', 'Logo', 'Notes', 'Thanked', 'Sponsor ID'],
      ['2027-01-01T10:00:00Z', 'Acme Eng', 'Pat', 'pat@acme.com', '', 'Jan Luncheon', 'EVT_AUDIT_MISS', 'Inquiry', '', '', '', '', 'sp_1'],
      ['2027-01-01T10:00:00Z', 'Beta Eng', 'Sam', 'sam@beta.com', '', 'Jan Luncheon', 'EVT_AUDIT_OK', 'Confirmed', '', '', '', '', 'sp_2'],
    ],
    'checkin!Attendees': [
      ['Reg #', 'Event', 'Date', 'Attendee', 'Additional attendees', 'Seats', 'Ticket', 'Dietary', 'Bought by', 'Email', 'Phone', 'Registered', 'Checked in', 'By', 'At', 'Attendee ID', 'Event ID'],
      [1, 'Past Luncheon', '2026-12-17', 'Alice', '', 2, 'Member', '', '', 'a@nv.gov', '', '', '', '', '', 'o1-1', 'EVT_PAST'],
    ],
    'checkin!Check-ins': [
      ['Event ID', 'Event', 'Attendee ID', 'Name', 'Checked in', 'By', 'At', 'Updated'],
      ['EVT_PAST', 'Past Luncheon', 'o1-1', 'Alice', true, 'chair@apwann.org', '2026-12-17T19:30:00Z', '2026-12-17T19:30:00Z'],
    ],
    'checkin!Feedback': [
      ['Received', 'Event ID', 'Luncheon', 'Overall', 'Speaker/topic', 'Comment', 'Topics wanted', 'Name', 'Email'],
      ['2026-12-17T21:30:00Z', 'EVT_PAST', 'Past Luncheon', 5, 5, 'Great!', '', '', ''],
      ['2026-12-17T22:00:00Z', 'EVT_PAST', 'Past Luncheon', 4, 4, 'Nice!', '', '', ''],
    ],
  });
  const env = {
    APWA_KV: kv,
    CHECKIN_SHEET_ID: 'checkin',
    SPONSORS_SHEET_ID: 'sponsors',
    CHAIR_EMAIL: 'chair@apwann.org',
    TREASURER_EMAIL: 'treasurer@apwann.org',
  };
  const eventDetails = [
    { id: 'EVT_AUDIT_MISS', name: 'Missing Stuff Luncheon', date: '2027-01-21', topic: '', speaker: 'TBD', pdh: null },
    { id: 'EVT_AUDIT_OK', name: 'Ready Luncheon', date: '2027-01-21', topic: 'Bridges', speaker: 'Jane Doe, PE', pdh: 1 },
    { id: 'EVT_PAST', name: 'Past Luncheon', date: '2026-12-17', topic: 'Water', speaker: 'Doa Ross, PE', pdh: 1 },
  ];
  const emails = [];
  const deps = {
    sheets,
    events: [],
    eventDetails,
    sendEmail: async (m) => emails.push(m),
  };

  // T-14 at 9:00 AM PST (2027-01-07T17:00:00Z) -> emails Chair ONLY for EVT_AUDIT_MISS
  await runRunbookCrons(new Date('2027-01-07T17:00:00Z'), env, deps);
  assert.equal(emails.length, 1);
  assert.equal(emails[0].nudgeType, 't14_audit');
  assert.equal(emails[0].eventId, 'EVT_AUDIT_MISS');
  assert.equal(emails[0].to, 'chair@apwann.org');
  assert.equal(emails[0].missing.includes('topic'), true);
  assert.equal(emails[0].missing.includes('speaker'), true);
  assert.equal(emails[0].missing.includes('pdh'), true);
  assert.equal(emails[0].missing.includes('unconfirmed sponsor'), true);

  // T+1 at 9:00 AM PST via worker.scheduled() (2026-12-18T17:00:00Z) -> sends wrap-up digest to Chair
  const handler = createHandler(deps);
  const pending = [];
  await handler.scheduled(
    { cron: '0 16,17 * * *', scheduledTime: Date.parse('2026-12-18T17:00:00Z') },
    env,
    { waitUntil: (p) => pending.push(p) },
  );
  await Promise.all(pending);

  assert.equal(emails.length, 2);
  assert.equal(emails[1].nudgeType, 't1_wrapup');
  assert.equal(emails[1].eventId, 'EVT_PAST');
  assert.equal(emails[1].to, 'chair@apwann.org');
  assert.equal(emails[1].registered, 2);
  assert.equal(emails[1].checkedIn, 1);
  assert.equal(emails[1].feedbackCount, 2);
  assert.equal(emails[1].text.includes('https://apwann.org/board/#feedback'), true);
  assert.equal(emails[1].text.includes('https://apwann.org/board/#sponsors'), true);
});

test('resolveOfficerEmails supports env.CHAIR_EMAIL / env.TREASURER_EMAIL and deps.officers without falling back to Chair when configured', () => {
  const officers = [
    { role: 'Young Professional Chair', email: 'yp@apwann.org' },
    { role: 'Branch Past-Chair', email: 'past@apwann.org' },
    { role: 'Branch Chair', email: 'chair@apwann.org' },
    { role: 'Branch Treasurer', email: 'treasurer@apwann.org' },
  ];

  // Whitespace env vars fall through to deps.officers cleanly
  assert.deepEqual(
    resolveOfficerEmails({ CHAIR_EMAIL: '  ', TREASURER_EMAIL: '' }, { officers }),
    { chairEmail: 'chair@apwann.org', treasurerEmail: 'treasurer@apwann.org' },
  );

  // Explicit env vars override officers and treasurerEmail does not fall back to Chair
  assert.deepEqual(
    resolveOfficerEmails({ CHAIR_EMAIL: 'env-chair@apwann.org', TREASURER_EMAIL: 'env-treas@apwann.org' }, { officers }),
    { chairEmail: 'env-chair@apwann.org', treasurerEmail: 'env-treas@apwann.org' },
  );

  // Only falls back to Chair when no Treasurer is configured anywhere
  assert.deepEqual(
    resolveOfficerEmails({ CHAIR_EMAIL: 'env-chair@apwann.org' }, {}),
    { chairEmail: 'env-chair@apwann.org', treasurerEmail: 'env-chair@apwann.org' },
  );
});

const SP_ROW_HEAD = ['Received', 'Company', 'Contact', 'Email', 'Phone', 'Luncheon', 'Event ID', 'Status'];
const READY = { id: 'EVT_JAN', name: 'January Luncheon', date: '2027-01-21', topic: 'Bridges', speaker: 'Jane Doe, PE', pdh: 1 };
const jobEnv = () => ({ APWA_KV: createMemoryKV(), CHECKIN_SHEET_ID: 'checkin', SPONSORS_SHEET_ID: 'sponsors', CHAIR_EMAIL: 'chair@apwann.org', TREASURER_EMAIL: 'treasurer@apwann.org' });

test('the 14-day check counts a sponsor who chose the month before the event existed', async () => {
  const run = async (eventId) => {
    const emails = [];
    const sheets = createMockSheets({ 'sponsors!Sponsors': [SP_ROW_HEAD, ['', 'Acme', '', '', '', '', eventId, 'Confirmed']] });
    await runRunbookCrons(new Date('2027-01-07T17:00:00Z'), jobEnv(), { sheets, events: [], eventDetails: [READY], sendEmail: async (m) => emails.push(m) });
    return emails.map((m) => m.missing);
  };
  assert.deepEqual(await run('m202701'), []);
  assert.deepEqual(await run('m202702'), [['unconfirmed sponsor']]);
});

test('a job that fails at 9 AM is tried again that day, does not stop the others, and the chair hears once if it never works', async () => {
  const good = createMockSheets({ 'sponsors!Sponsors': [SP_ROW_HEAD] });
  let down = true;
  const sheets = { ...good, getValues: async (e, id, range) => {
    if (down && id === 'sponsors') throw new Error('Sheets API error: HTTP 503');
    return good.getValues(e, id, range);
  } };
  const past = { id: 'EVT_DEC', name: 'Other Luncheon', date: '2027-01-06' };
  const emails = [];
  const env = jobEnv();
  const deps = { sheets, events: [], eventDetails: [READY, past], sendEmail: async (m) => emails.push(m) };
  const kinds = () => emails.map((m) => m.nudgeType);

  await runRunbookCrons(new Date('2027-01-07T17:00:00Z'), env, deps);
  assert.deepEqual(kinds(), ['t1_wrapup'], 'the other luncheon still gets its summary, and no false sponsor alarm goes out');
  assert.match(emails[0].text, /apwann\.org\/board\/#certificates/);
  assert.doesNotMatch(emails[0].text, /APWA PDH menu/);

  await runRunbookCrons(new Date('2027-01-08T00:30:00Z'), env, deps);   // 4:30 PM, the last try
  await runRunbookCrons(new Date('2027-01-08T00:31:00Z'), env, deps);
  assert.deepEqual(kinds(), ['t1_wrapup', 'job_failed']);
  assert.equal(emails[1].to, 'chair@apwann.org');
  assert.match(emails[1].subject, /14-day check for January Luncheon/);

  down = false;
  await runRunbookCrons(new Date('2027-01-08T00:32:00Z'), env, deps);
  assert.deepEqual(kinds(), ['t1_wrapup', 'job_failed', 't14_audit']);
});

test('the chair is told once when registrations have not come in from Square for hours', async () => {
  const emails = [];
  const env = { ...jobEnv(), SQUARE_TOKEN: 'x' };
  const handler = createHandler({ sheets: createMockSheets(), events: [], eventVariationMap: {}, sendEmail: async (m) => emails.push(m), fetchImpl: async () => new Response('{}', { status: 500 }) });
  const hourly = async (iso) => {
    const jobs = [];
    await handler.scheduled({ cron: '15 * * * *', scheduledTime: Date.parse(iso) }, env, { waitUntil: (p) => jobs.push(p) });
    await Promise.allSettled(jobs);
  };
  await env.APWA_KV.put('reconcile:last', JSON.stringify({ ok: true, at: '2027-01-10T10:15:00Z' }));
  await hourly('2027-01-10T11:15:00Z');
  assert.equal(emails.length, 0);
  await hourly('2027-01-10T18:15:00Z');
  await hourly('2027-01-10T19:15:00Z');
  assert.equal(emails.length, 1);
  assert.match(emails[0].subject, /hourly update from Square/);
});

test('4:30 PM: a headcount changed after it was sent gets a reminder; an unchanged one does not', async () => {
  const run = async (row) => {
    const emails = [];
    const sheets = createMockSheets({ [`checkin!${SHEET_HEADCOUNT}`]: [HC_HEAD, row], 'checkin!Attendees': [['Reg #']] });
    await runRunbookCrons(new Date('2027-01-20T00:30:00Z'), { APWA_KV: createMemoryKV(), CHECKIN_SHEET_ID: 'checkin', CHAIR_EMAIL: 'c@example.test', TREASURER_EMAIL: 't@example.test' },
      { sheets, events: [{ id: 'E1', name: 'Jan', date: '2027-01-21' }], eventDetails: [], sendEmail: async (m) => emails.push(m) });
    return emails;
  };
  const row = (count, sentTotal, notes, sentNotes) => ['E1', 'Jan', '2027-01-21', '', 3, JSON.stringify([{ id: 'x', label: 'Comps', count }]), notes, '2027-01-19T20:00:00Z', 't@example.test', sentTotal, sentNotes];
  assert.equal((await run(row(4, 4, 'Podium', 'Podium'))).length, 0);
  const [m] = await run(row(6, 4, 'Podium', 'Podium'));
  assert.match(m.subject, /Changed After It Was Sent/);
  assert.match(m.text, /venue was told 4[\s\S]*Total: 6/);
  assert.match((await run(row(4, 4, 'Podium and mic', 'Podium')))[0].text, /notes are different/);
});

test('an email that went out is not sent again or reported as failed when noting it down fails', async () => {
  const emails = [];
  const env = jobEnv(), put = env.APWA_KV.put.bind(env.APWA_KV);
  let fails = 1;
  env.APWA_KV.put = async (k, ...a) => { if (k.includes(':t14_audit') && fails-- > 0) throw new Error('KV 429'); return put(k, ...a); };
  const deps = { sheets: createMockSheets({ 'sponsors!Sponsors': [SP_ROW_HEAD] }), events: [], eventDetails: [READY], sendEmail: async (m) => emails.push(m) };
  await runRunbookCrons(new Date('2027-01-07T17:00:00Z'), env, deps);
  await runRunbookCrons(new Date('2027-01-08T00:30:00Z'), env, deps);
  assert.deepEqual(emails.map((m) => m.nudgeType), ['t14_audit']);
  // Even when it can never be noted, it is not called a failed job.
  const other = jobEnv(), sent = [];
  other.APWA_KV.put = async () => { throw new Error('KV down'); };
  await runRunbookCrons(new Date('2027-01-08T00:30:00Z'), other, { ...deps, sendEmail: async (m) => sent.push(m) });
  assert.deepEqual(sent.map((m) => m.nudgeType), ['t14_audit']);
});
