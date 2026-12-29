import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FakeSpreadsheet, makeServices, loadGs, gsConst } from './fakes.mjs';
import { TARGETS, stage } from '../../gas/stage.mjs';

const REPO = path.resolve(import.meta.dirname, '..', '..');
const SP_HEAD = ['Received', 'Company', 'Contact', 'Email', 'Phone', 'Luncheon', 'Event ID', 'Status', 'Amount', 'Logo', 'Notes', 'Thanked'];

function post(gs, body) {
  return JSON.parse(gs.doPost({ postData: { contents: JSON.stringify(body) } }).s);
}

test('gas manifests, clasp examples, .gitignore, and stage.mjs --check are valid', () => {
  for (const name of ['checkin', 'certificates']) {
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO, 'gas', name, 'appsscript.json'), 'utf8'));
    assert.equal(manifest.timeZone, 'America/Los_Angeles');
    assert.equal(manifest.runtimeVersion, 'V8');
    const services = manifest.dependencies?.enabledAdvancedServices || [];
    assert.ok(services.some(s => s.serviceId === 'gmail' && s.version === 'v1'), `${name} has Gmail v1`);
    if (name === 'checkin') {
      assert.deepEqual(manifest.webapp, { executeAs: 'USER_DEPLOYING', access: 'ANYONE_ANONYMOUS' });
    } else {
      assert.equal(manifest.webapp, undefined, `${name} is container-bound, not a web app`);
    }
    const claspEx = JSON.parse(fs.readFileSync(path.join(REPO, 'gas', name, '.clasp.json.example'), 'utf8'));
    assert.deepEqual(claspEx, { scriptId: 'REPLACE_WITH_SCRIPT_ID', rootDir: '.' });
  }

  const gitignore = fs.readFileSync(path.join(REPO, '.gitignore'), 'utf8');
  assert.match(gitignore, /^gas\/\*\/Code\.gs$/m);
  assert.match(gitignore, /^gas\/\*\/CheckIn\.gs$/m);
  assert.match(gitignore, /^gas\/\*\/Certificates\.gs$/m);
  assert.match(gitignore, /^gas\/\*\/Agenda\.gs$/m);
  assert.match(gitignore, /^gas\/\*\/\.clasp\.json$/m);

  const checkOut = execFileSync(process.execPath, [path.join(REPO, 'gas', 'stage.mjs'), '--check'], { encoding: 'utf8' });
  assert.match(checkOut, /build\/checkin\.gs -> gas\/checkin\/CheckIn\.gs/);
  assert.match(checkOut, /build\/certificates\.gs -> gas\/certificates\/Code\.gs/);
  assert.match(checkOut, /build\/certificates\.gs -> gas\/checkin\/Certificates\.gs/);
  assert.match(checkOut, /build\/agenda\.gs -> gas\/checkin\/Agenda\.gs/);
});

test('gas/stage.mjs copies exact sources only when not in --check mode', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gas-stage-'));
  try {
    for (const t of TARGETS) {
      fs.mkdirSync(path.dirname(path.join(tmp, t.src)), { recursive: true });
      fs.mkdirSync(path.dirname(path.join(tmp, t.manifest)), { recursive: true });
      fs.copyFileSync(path.join(REPO, t.src), path.join(tmp, t.src));
      fs.copyFileSync(path.join(REPO, t.manifest), path.join(tmp, t.manifest));
    }
    const checked = stage({ check: true, root: tmp });
    assert.equal(checked.length, TARGETS.length);
    for (const t of TARGETS) assert.equal(fs.existsSync(path.join(tmp, t.dest)), false, '--check does not write files');

    const staged = stage({ check: false, root: tmp });
    assert.equal(staged.length, TARGETS.length);
    for (const t of TARGETS) {
      assert.equal(fs.readFileSync(path.join(tmp, t.dest), 'utf8'), fs.readFileSync(path.join(REPO, t.src), 'utf8'));
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the old board passphrase only reads the sponsor list; everything else needs the Worker key', () => {
  const hash = (p) => crypto.createHash('sha256').update('apwa-checkin:' + p).digest('hex');
  const s = makeServices(new FakeSpreadsheet({ Sponsors: [['Received', 'Company', 'Contact', 'Email', 'Phone', 'Luncheon', 'Event ID', 'Status']] }), { props: { ATTENDEES_PASSPHRASE: 'pw', DRAFT_API_KEY: 'worker-key' } });
  const gs = loadGs(['checkin.gs'], s.g);
  assert.equal(post(gs, { op: 'sp-list', key: hash('pw') }).ok, true);
  assert.deepEqual(post(gs, { op: 'sp-list', key: 'wrong' }), { ok: false, error: 'key' });
  for (const op of ['get', 'set', 'roster', 'sp-board', 'sp-status', 'fb-board', 'draft-email', 'send-email', 'bulk-draft', 'newsletter-kit', 'file-invoice', 'file-logo', 'file-email', 'email-copies', 'file-backup', 'agenda-list', 'agenda-make', 'agenda-update', 'nope']) {
    assert.deepEqual(post(gs, { op, key: hash('pw'), event: 'EV1', subject: 'S' }), { ok: false, error: 'key' }, op);
  }
  assert.equal(s.log.drafts.length, 0);
  assert.equal(post(gs, { op: 'get', key: 'worker-key', event: 'EV1' }).ok, true);
});

test('draft-email op: rejects missing or invalid keys and the board passphrase, accepts DRAFT_API_KEY', () => {
  const props = { ATTENDEES_PASSPHRASE: 'board-secret', DRAFT_API_KEY: 'draft-secret-token' };
  const s = makeServices(new FakeSpreadsheet({}), { props });
  const gs = loadGs(['checkin.gs'], s.g);

  assert.deepEqual(post(gs, { op: 'draft-email', subject: 'Promo' }), { ok: false, error: 'key' });
  assert.deepEqual(post(gs, { op: 'draft-email', key: 'wrong-secret-token', subject: 'Promo' }), { ok: false, error: 'key' });
  assert.equal(s.log.drafts.length, 0);

  const r1 = post(gs, { op: 'draft-email', key: 'draft-secret-token', eventKey: 'jan-2027', subject: 'Jan Promo', body: 'Hello' });
  assert.equal(r1.ok, true);
  assert.equal(r1.updated, false);
  assert.equal(s.log.drafts.length, 1);
  assert.equal(s.log.sent.length, 0);

  const passHash = crypto.createHash('sha256').update('apwa-checkin:board-secret').digest('hex');
  const r2 = post(gs, { op: 'draft-email', key: passHash, eventKey: 'feb-2027', subject: 'Feb Promo', body: 'Hi' });
  assert.deepEqual(r2, { ok: false, error: 'key' });
  assert.equal(s.log.drafts.length, 1);
  assert.equal(s.log.sent.length, 0);
});

test('draft-email op: stores DRAFT_ID_<eventKey> and updates existing draft on repeat call without duplicating', () => {
  const props = { DRAFT_API_KEY: 'api-key-1' };
  const s = makeServices(new FakeSpreadsheet({}), { props });
  const gs = loadGs(['checkin.gs'], s.g);

  const first = post(gs, {
    op: 'draft-email',
    key: 'api-key-1',
    eventKey: '2027-01-luncheon',
    to: 'apwann.chair@gmail.com',
    subject: 'January Luncheon Promo v1',
    body: 'Plain text v1',
    htmlBody: '<p>HTML v1</p>',
  });
  assert.deepEqual(first, { ok: true, draftId: 'd1', threadId: '', updated: false, eventKey: '2027-01-luncheon' });
  assert.equal(props['DRAFT_ID_2027-01-luncheon'], 'd1');
  assert.equal(s.log.drafts.length, 1);

  const second = post(gs, {
    op: 'draft-email',
    key: 'api-key-1',
    eventKey: '2027-01-luncheon',
    to: 'apwann.chair@gmail.com',
    subject: 'January Luncheon Promo v2',
    body: 'Plain text v2',
    htmlBody: '<p>HTML v2</p>',
  });
  assert.deepEqual(second, { ok: true, draftId: 'd1', threadId: '', updated: true, eventKey: '2027-01-luncheon' });
  assert.equal(s.log.drafts.length, 1, 'does not create a duplicate draft');
  assert.equal(s.log.draftUpdates.length, 1);
  assert.equal(s.log.drafts[0].subject, 'January Luncheon Promo v2');
  assert.equal(s.log.drafts[0].body, 'Plain text v2');
  assert.equal(s.log.drafts[0].o.htmlBody, '<p>HTML v2</p>');
  assert.equal(s.log.sent.length, 0, 'never sends email');

  // If the draft was deleted in Gmail, regenerating creates a fresh draft and updates the stored ID.
  s.g.GmailApp.getDraft = () => null;
  const third = post(gs, {
    op: 'draft-email',
    key: 'api-key-1',
    eventKey: '2027-01-luncheon',
    subject: 'January Luncheon Promo v3',
    body: 'Plain text v3',
  });
  assert.deepEqual(third, { ok: true, draftId: 'd2', threadId: '', updated: false, eventKey: '2027-01-luncheon' });
  assert.equal(props['DRAFT_ID_2027-01-luncheon'], 'd2');
  assert.equal(s.log.drafts.length, 2);
});

test('draft-email op: ends with the account\'s Gmail signature, or the given sign-off when there is none', () => {
  const s = makeServices(new FakeSpreadsheet({}), { props: { DRAFT_API_KEY: 'k1' } });
  let sendAs = [{ isPrimary: true, signature: 'old' }, { isDefault: true, signature: '<div><b>Pat Chair</b></div><div>R&amp;D</div>' }];
  s.g.Gmail = { Users: { Settings: { SendAs: { list: () => ({ sendAs }) } } } };
  const gs = loadGs(['checkin.gs'], s.g);
  const draft = (o) => { assert.equal(post(gs, { op: 'draft-email', key: 'k1', subject: 'Thanks', to: 'a@b.com', signoff: 'Typed <Name>', ...o }).ok, true); return s.log.drafts.at(-1); };

  let d = draft({ body: 'Hi <Pat>,\nThanks' });
  assert.equal(d.body, 'Hi <Pat>,\nThanks\n\nPat Chair\nR&D');
  assert.equal(d.o.htmlBody, 'Hi &lt;Pat&gt;,<br>Thanks<br><br><div><b>Pat Chair</b></div><div>R&amp;D</div>');
  assert.match(draft({ body: 'x', htmlBody: '<p>x</p>' }).o.htmlBody, /^<p>x<\/p><br><br><div><b>Pat Chair/);

  sendAs = [{ isDefault: true, signature: '' }];
  d = draft({ body: 'Hi' });
  assert.equal(d.body, 'Hi\n\nTyped <Name>');
  assert.equal(d.o.htmlBody, undefined);
  assert.match(draft({ body: 'x', htmlBody: '<p>x</p>' }).o.htmlBody, /Typed &lt;Name&gt;$/);
});

test('draft-email op: keep opens an unsent draft again without changing it', () => {
  const s = makeServices(new FakeSpreadsheet({}), { props: { DRAFT_API_KEY: 'k1' } });
  const gs = loadGs(['checkin.gs'], s.g);
  const ask = () => post(gs, { op: 'draft-email', key: 'k1', eventKey: 'sponsor_1', keep: true, to: 'a@b.com', subject: 'S', body: 'Hi Pat,' });
  assert.equal(ask().draftId, 'd1');
  s.log.drafts[0].body = 'edited by hand';
  assert.equal(ask().draftId, 'd1');
  assert.equal(s.log.drafts.length, 1);
  assert.equal(s.log.draftUpdates.length, 0);
  assert.equal(s.log.drafts[0].body, 'edited by hand');
  s.g.GmailApp.getDraft = () => null;   // sent or deleted
  assert.equal(ask().draftId, 'd2');
});

test('draft-email op: validates base64 PNG attachments (filename, mimeType, base64 data)', () => {
  const props = { DRAFT_API_KEY: 'api-key-1' };
  const s = makeServices(new FakeSpreadsheet({}), { props });
  const gs = loadGs(['checkin.gs'], s.g);
  const pngB64 = Buffer.from('fake-png-payload').toString('base64');

  assert.deepEqual(post(gs, {
    op: 'draft-email', key: 'api-key-1', subject: 'Promo',
    attachments: [{ filename: '../evil.png', mimeType: 'image/png', data: pngB64 }],
  }), { ok: false, error: 'attachment-filename' });

  assert.deepEqual(post(gs, {
    op: 'draft-email', key: 'api-key-1', subject: 'Promo',
    attachments: [{ filename: 'promo.jpg', mimeType: 'image/png', data: pngB64 }],
  }), { ok: false, error: 'attachment-filename' });

  assert.deepEqual(post(gs, {
    op: 'draft-email', key: 'api-key-1', subject: 'Promo',
    attachments: [{ filename: 'promo.png', mimeType: 'image/jpeg', data: pngB64 }],
  }), { ok: false, error: 'attachment-type' });

  assert.deepEqual(post(gs, {
    op: 'draft-email', key: 'api-key-1', subject: 'Promo',
    attachments: [{ filename: 'promo.png', mimeType: 'image/png', data: 'not!valid!b64' }],
  }), { ok: false, error: 'attachment-data' });

  // A speaker's calendar invite, only with its own type
  const ics = { filename: 'Luncheon.ics', mimeType: 'text/calendar', data: pngB64 };
  assert.equal(post(gs, { op: 'draft-email', key: 'api-key-1', to: 'a@b.com', subject: 'Invite', attachments: [ics] }).ok, true);
  assert.equal(s.log.drafts.pop().o.attachments[0].getContentType(), 'application/ics', 'a type that shows when the draft is opened');
  assert.deepEqual(post(gs, { op: 'draft-email', key: 'api-key-1', subject: 'Invite', attachments: [{ ...ics, mimeType: 'image/png' }] }), { ok: false, error: 'attachment-type' });

  const ok = post(gs, {
    op: 'draft-email', key: 'api-key-1', eventKey: 'jan-promo', subject: 'Promo', body: 'See attached',
    attachments: [{ filename: 'January Promo Card.png', mimeType: 'image/png', data: pngB64 }],
  });
  assert.equal(ok.ok, true);
  assert.equal(s.log.drafts.length, 1);
  const att = s.log.drafts[0].o.attachments;
  assert.equal(att.length, 1);
  assert.equal(att[0].getName(), 'January Promo Card.png');
  assert.equal(att[0].getContentType(), 'image/png');
  assert.equal(Buffer.from(att[0].getBytes()).toString('utf8'), 'fake-png-payload');
});

test('draft-email op: falls back to CHAPTER_SOCIAL_EMAIL Script Property when b.to is empty', () => {
  const props = { DRAFT_API_KEY: 'api-key-1', CHAPTER_SOCIAL_EMAIL: 'Chapter.Social@apwa-nv.org' };
  const s = makeServices(new FakeSpreadsheet({}), { props });
  const gs = loadGs(['checkin.gs'], s.g);

  const fallbackRes = post(gs, {
    op: 'draft-email',
    key: 'api-key-1',
    eventKey: 'promo-fallback',
    subject: 'Promo Fallback',
    body: 'Hello',
    to: '',
  });
  assert.equal(fallbackRes.ok, true);
  assert.equal(s.log.drafts[0].to, 'chapter.social@apwa-nv.org');

  const overrideRes = post(gs, {
    op: 'draft-email',
    key: 'api-key-1',
    eventKey: 'promo-override',
    subject: 'Promo Override',
    body: 'Hello',
    to: 'custom@apwa-nv.org',
  });
  assert.equal(overrideRes.ok, true);
  assert.equal(s.log.drafts[1].to, 'custom@apwa-nv.org');
});

test('Sheet ID Script Properties override defaults and fall back when unset across checkin and certificates', () => {
  const defaultCheckinId = gsConst('checkin.gs', 'SHEET_ID');
  const defaultMembersId = gsConst('checkin.gs', 'MEMBERS_SHEET_ID');
  const defaultSponsorsId = gsConst('checkin.gs', 'SPONSORS_SHEET_ID');

  const spRow = (co, ev, st) => {
    const r = SP_HEAD.map(() => '');
    r[1] = co; r[3] = 'pat@example.com'; r[2] = 'Pat'; r[6] = ev; r[7] = st;
    return r;
  };
  const customCheckin = new FakeSpreadsheet({
    'Check-ins': [['Event ID', 'Event', 'Attendee ID', 'Name', 'Checked in', 'By', 'At', 'Updated'], ['EV9', 'Sep', 'a9', 'Custom Name', true, 'Chair', new Date('2027-09-15T18:00:00Z'), new Date()]],
  });
  const defaultCheckin = new FakeSpreadsheet({
    'Check-ins': [['Event ID', 'Event', 'Attendee ID', 'Name', 'Checked in', 'By', 'At', 'Updated'], ['EV9', 'Sep', 'a1', 'Default Name', true, 'Chair', new Date('2027-09-15T18:00:00Z'), new Date()]],
  });
  const customMembers = new FakeSpreadsheet({ Members: [['Name', 'E-mail Address'], ['Custom Member', 'custom@example.com']] });
  const defaultMembers = new FakeSpreadsheet({ Members: [['Name', 'E-mail Address'], ['Default Member', 'default@example.com']] });
  const customSponsors = new FakeSpreadsheet({ Sponsors: [SP_HEAD, spRow('Custom Sponsor Co', 'EV9', 'Paid')] });
  const defaultSponsors = new FakeSpreadsheet({ Sponsors: [SP_HEAD, spRow('Default Sponsor Co', 'EV9', 'Paid')] });

  const byId = {
    [defaultCheckinId]: defaultCheckin,
    [defaultMembersId]: defaultMembers,
    [defaultSponsorsId]: defaultSponsors,
    'CUSTOM_CK_ID': customCheckin,
    'CUSTOM_MB_ID': customMembers,
    'CUSTOM_SP_ID': customSponsors,
  };
  const key = crypto.createHash('sha256').update('apwa-checkin:pw').digest('hex');

  // 1. Default fallback when Script Properties are unset
  const sDefault = makeServices(defaultCheckin, { props: { ATTENDEES_PASSPHRASE: 'pw', DRAFT_API_KEY: 'worker-key' }, byId });
  const gsDefault = loadGs(['checkin.gs'], sDefault.g);
  assert.equal(gsDefault.propSheetId_('CHECKIN_SHEET_ID', defaultCheckinId), defaultCheckinId);
  assert.ok(post(gsDefault, { op: 'get', key: 'worker-key', event: 'EV9' }).checks.a1);
  assert.deepEqual(post(gsDefault, { op: 'sp-list', key }).sponsors, { EV9: ['Default Sponsor Co'] });
  assert.equal(gsDefault.lsMemberRows_(gsDefault.lsMembers_(), 'default@example.com').length, 1);

  // 2. Overridden by Script Properties in checkin.gs
  const overrideProps = {
    ATTENDEES_PASSPHRASE: 'pw',
    DRAFT_API_KEY: 'worker-key',
    CHECKIN_SHEET_ID: 'CUSTOM_CK_ID',
    MEMBERS_SHEET_ID: 'CUSTOM_MB_ID',
    SPONSORS_SHEET_ID: 'CUSTOM_SP_ID',
  };
  const sCustom = makeServices(defaultCheckin, { props: overrideProps, byId });
  const gsCustom = loadGs(['checkin.gs'], sCustom.g);
  assert.ok(post(gsCustom, { op: 'get', key: 'worker-key', event: 'EV9' }).checks.a9);
  assert.deepEqual(post(gsCustom, { op: 'sp-list', key }).sponsors, { EV9: ['Custom Sponsor Co'] });
  assert.match(gsCustom.spUrl_(), /CUSTOM_SP_ID/);
  assert.equal(gsCustom.lsMemberRows_(gsCustom.lsMembers_(), 'custom@example.com').length, 1);

  // 3. certificates.gs uses CHECKIN_SHEET_ID (when standalone/no active sheet)
  const sCert = makeServices(new FakeSpreadsheet({ 'PDH Settings': [] }), {
    props: { CHECKIN_SHEET_ID: 'CUSTOM_CK_ID' },
    byId,
  });
  sCert.g.SpreadsheetApp.getActiveSpreadsheet = () => null;
  const gsCert = loadGs(['certificates.gs'], sCert.g);
  assert.equal(gsCert.certSs_(), customCheckin);
});

test('ISO-8601 datetime strings written by Worker are handled identically to Date objects in checkin.gs and certificates.gs', () => {
  const isoOld = '2026-12-20T04:00:00.000Z';
  const isoNew = '2026-12-20T05:00:00.000Z';
  const recentIso = new Date(Date.now() - 2 * 60000).toISOString();
  const expiredIso = new Date(Date.now() - 10 * 86400000).toISOString();
  const key = 'worker-key';

  const ss = new FakeSpreadsheet({
    'Check-ins': [
      ['Event ID', 'Event', 'Attendee ID', 'Name', 'Checked in', 'By', 'At', 'Updated'],
      ['EV1', 'Dec Luncheon', 'a1', 'Ann', true, 'board@apwann.org', isoNew, isoNew],
    ],
    Sponsors: [
      SP_HEAD,
      [isoOld, 'Ray Eng', 'Pat', 'Pat@Ray.com', '', 'Dec Luncheon', 'EV1', 'Inquiry', '', '', '', ''],
    ],
    Feedback: [
      ['Received', 'Event ID', 'Luncheon', 'Overall', 'Speaker/topic', 'Comment', 'Topics wanted', 'Name', 'Email'],
      [isoOld, 'EV1', 'Dec Luncheon', 5, 4, 'Great', 'Water', '', ''],
    ],
    Members: [['Name', 'E-mail Address']],
    'Sign-ups': [
      ['Email', 'Name', 'Organization', 'Request', 'Status', 'Requested', 'Done', 'Token'],
      ['ann@x.com', 'Ann', '', 'Join', 'Pending', expiredIso, '', 'a'.repeat(32)],
    ],
  });
  const s = makeServices(ss, { props: { ATTENDEES_PASSPHRASE: 'pw', DRAFT_API_KEY: key } });
  const gs = loadGs(['checkin.gs', 'certificates.gs'], s.g);

  // lsIsDate_ & lsRecent_
  assert.equal(gs.lsIsDate_(isoOld), true);
  assert.equal(gs.lsIsDate_(new Date(isoOld)), true);
  assert.equal(gs.lsIsDate_('2026-12-20'), false);
  assert.equal(gs.lsIsDate_('not-a-date'), false);
  assert.equal(gs.lsRecent_(recentIso, 10), true);
  assert.equal(gs.lsRecent_(isoOld, 10), false);

  // read_() and set_()
  assert.equal(gs.read_('EV1').a1.at, isoNew);
  gs.set_({ event: 'EV1', eventName: 'Dec Luncheon', id: 'a1', name: 'Ann', in: false, by: 'old', at: isoOld });
  assert.equal(gs.read_('EV1').a1.in, true, 'older tap does not overwrite newer ISO-8601 check-in');
  gs.set_({ event: 'EV1', eventName: 'Dec Luncheon', id: 'a1', name: 'Ann', in: false, by: 'new', at: '2026-12-20T06:00:00.000Z' });
  assert.equal(gs.read_('EV1').a1.in, false, 'newer tap updates ISO-8601 check-in');

  // spRowKey_(), sp-board, sp-status, fb-board
  const expectedMs = Date.parse(isoOld);
  assert.equal(gs.spRowKey_([isoOld, '', '', 'Pat@Ray.com', '', '', 'EV1']), `${expectedMs}|pat@ray.com|EV1`);
  const sp = post(gs, { op: 'sp-board', key });
  assert.equal(sp.sponsors[0].received, isoOld);
  assert.equal(sp.sponsors[0].key, `${expectedMs}|pat@ray.com|EV1`);
  assert.deepEqual(post(gs, { op: 'sp-status', key, row: sp.sponsors[0].key, status: 'Paid' }), { ok: true });
  const fb = post(gs, { op: 'fb-board', key });
  assert.equal(fb.luncheons[0].last, isoOld);
  assert.equal(fb.luncheons[0].comments[0].at, isoOld);

  // lsConfirm_ handles expired ISO-8601 Requested timestamp without throwing
  assert.deepEqual(post(gs, { op: 'ls-confirm', token: 'a'.repeat(32) }), { ok: false, error: 'expired' });

  // certificates.gs: certIsDate_, certDate_, certEventsFromChecks_
  assert.equal(gs.certIsDate_(isoOld), true);
  assert.equal(gs.certIsDate_(new Date(isoOld)), true);
  assert.equal(gs.certIsDate_(''), false);
  assert.equal(gs.certIsDate_('2026-12-20'), false);
  assert.equal(gs.certDate_(isoOld).toISOString(), isoOld);
  assert.equal(gs.certDay_('2026-12-20'), '2026-12-20');
  assert.equal(gs.certDay_(isoOld), '2026-12-19', 'UTC 04:00 is previous evening in Pacific time, matching Date');
  const ckIso = [
    ['Event ID', 'Event', 'Attendee ID', 'Name', 'Checked in', 'By', 'At', 'Updated'],
    ['EV1', 'Dec Luncheon', 'a1', 'Ann', true, 'board@apwann.org', '2026-12-17T20:00:00.000Z', '2026-12-17T20:00:00.000Z'],
  ];
  assert.deepEqual(Array.from(gs.certEventsFromChecks_(ckIso), e => [e.id, e.date]), [['EV1', '2026-12-17']]);
});

test('setup() in checkin.gs requests Gmail scope via GmailApp.getAliases()', () => {
  const ss = new FakeSpreadsheet({
    'Check-ins': [['Event ID', 'Event', 'Attendee ID', 'Name', 'Checked in', 'By', 'At', 'Updated']],
    Members: [['Name', 'E-mail Address']],
  });
  const s = makeServices(ss, { props: { ATTENDEES_PASSPHRASE: 'pw' } });
  const gs = loadGs(['checkin.gs'], s.g);
  gs.setup();
  assert.equal(s.log.gmailAliasesChecked, 1);
});

test('send-email op: Worker key only, validates, sends once per id, and stops at the daily limits', () => {
  const props = { ATTENDEES_PASSPHRASE: 'board-secret', DRAFT_API_KEY: 'send-key', 'SITE_SENT_2020-01-01': 'old' };
  const s = makeServices(new FakeSpreadsheet({}), { props });
  const gs = loadGs(['checkin.gs'], s.g);
  const msg = (o) => ({ op: 'send-email', key: 'send-key', id: 'message-1', to: 'a@nv.gov,b@nv.gov', cc: 'c@nv.gov', replyTo: 'd@nv.gov', subject: 'Head\r\ncount', body: 'Total: 40', ...o });

  const passHash = crypto.createHash('sha256').update('apwa-checkin:board-secret').digest('hex');
  for (const key of [undefined, 'wrong', passHash]) assert.deepEqual(post(gs, msg({ key })), { ok: false, error: 'key' });
  for (const [o, error] of [
    [{ id: '' }, 'id'], [{ subject: ' ' }, 'subject'], [{ to: '' }, 'to'], [{ to: 'a@nv.gov,nope' }, 'to'], [{ cc: 'nope' }, 'to'],
    [{ replyTo: 'nope' }, 'replyTo'], [{ to: 'a@x.co,b@x.co,c@x.co,d@x.co,e@x.co' }, 'recipients'],
  ]) assert.deepEqual(post(gs, msg(o)), { ok: false, error });
  assert.equal(s.log.sent.length, 0);

  assert.deepEqual(post(gs, msg()), { ok: true, id: 'message-1' });
  assert.deepEqual(JSON.parse(JSON.stringify(s.log.sent)), [{
    to: 'a@nv.gov,b@nv.gov', name: 'APWA Northern Nevada Branch', subject: 'Head count', body: 'Total: 40', cc: 'c@nv.gov', replyTo: 'd@nv.gov',
  }]);
  assert.equal(post(gs, msg()).repeat, true);
  assert.equal(s.log.sent.length, 1, 'a retried id is not sent twice');
  assert.equal(props['SITE_SENT_2020-01-01'], undefined, 'earlier days are cleared');

  const pdf = { filename: 'APWA Invoice 2026-12-26-04 - A & B.pdf', data: 'JVBERg==' };
  for (const [a, error] of [['x', 'attachments'], [Array(12).fill(pdf), 'attachments'], [[{ ...pdf, filename: 'run.exe' }], 'attachment-filename'], [[{ ...pdf, filename: '../a.pdf' }], 'attachment-filename'], [[{ ...pdf, data: '' }], 'attachment-data']]) {
    assert.deepEqual(post(gs, msg({ id: 'message-1b', attachments: a })), { ok: false, error });
  }
  assert.equal(post(gs, msg({ id: 'message-1b', attachments: [pdf] })).ok, true);
  assert.equal(s.log.sent.pop().attachments.length, 1);

  s.g.MailApp.getRemainingDailyQuota = () => 2;
  assert.deepEqual(post(gs, msg({ id: 'message-2' })), { ok: false, error: 'busy' });
  s.g.MailApp.getRemainingDailyQuota = () => 100;
  for (let i = 0; i < 48; i++) assert.equal(post(gs, msg({ id: 'message-n' + i })).ok, true);
  assert.deepEqual(post(gs, msg({ id: 'message-last' })), { ok: false, error: 'busy' });
  assert.equal(s.log.sent.length, 49);
});

test('file-invoice op: Worker key only, files in a yearly folder it makes once', () => {
  const s = makeServices(new FakeSpreadsheet({}), { props: { ATTENDEES_PASSPHRASE: 'b', DRAFT_API_KEY: 'send-key' } });
  const gs = loadGs(['checkin.gs'], s.g);
  const home = s.g.DriveApp.createFolder('Sponsors');
  const msg = (o) => ({ op: 'file-invoice', key: 'send-key', folderId: home.getId(), year: '2026-27', filename: 'APWA Invoice 2026-12-26-04 - A & B.pdf', data: 'JVBERg==', ...o });
  for (const [o, error] of [[{ key: 'x' }, 'key'], [{ filename: '../a.pdf' }, 'filename'], [{ filename: 'a.exe' }, 'filename'], [{ year: '26' }, 'year'], [{ data: '' }, 'data']]) assert.deepEqual(post(gs, msg(o)), { ok: false, error });
  assert.equal(post(gs, msg()).ok, true);
  assert.equal(post(gs, msg({ filename: 'second.pdf' })).ok, true);
  assert.deepEqual(s.log.folders.filter((f) => /Invoices/.test(f)), ['Invoices 2026-27']);
  assert.deepEqual(s.log.files.map((f) => f.folder), ['Invoices 2026-27', 'Invoices 2026-27']);
});

test('file-logo op: Worker key only, pictures only, in one Sponsor Logos folder; another day keeps both', () => {
  const s = makeServices(new FakeSpreadsheet({}), { props: { DRAFT_API_KEY: 'send-key' } });
  const gs = loadGs(['checkin.gs'], s.g);
  const home = s.g.DriveApp.createFolder('Sponsors');
  const msg = (o) => ({ op: 'file-logo', key: 'send-key', folderId: home.getId(), filename: 'A & B 2027-01-05.svg', data: 'PHN2Zy8+', ...o });
  for (const [o, error] of [[{ key: 'x' }, 'key'], [{ filename: '../a.png' }, 'filename'], [{ filename: 'a.html' }, 'filename'], [{ data: '' }, 'data']]) assert.deepEqual(post(gs, msg(o)), { ok: false, error });
  assert.equal(post(gs, msg()).ok, true);
  assert.equal(post(gs, msg({ filename: 'A & B 2027-05-05.png' })).ok, true);
  assert.deepEqual(s.log.folders.filter((f) => /Logos/.test(f)), ['Sponsor Logos']);
  assert.deepEqual(s.log.files.map((f) => f.folder), ['Sponsor Logos', 'Sponsor Logos']);
});

test('file-email op: a PDF to read and a page to copy from, by kind; the same name replaces the copy; no PDF still keeps the page', () => {
  const s = makeServices(new FakeSpreadsheet({}), { props: { DRAFT_API_KEY: 'send-key' } });
  const home = s.g.DriveApp.createFolder('Any name');
  s.g.PropertiesService.getScriptProperties().setProperty('EMAILS_FOLDER_ID', home.getId());
  const gs = loadGs(['checkin.gs'], s.g);
  const msg = (o) => ({ op: 'file-email', key: 'send-key', kind: 'template', name: 'Lunch: Q&A "soon"', html: '<html><body>Hi</body></html>', data: '{"name":"</script><b>"}', ...o });
  for (const [o, error] of [[{ key: 'x' }, 'key'], [{ kind: 'constructor' }, 'kind'], [{ kind: 'newsletter' }, 'month'], [{ kind: 'newsletter', month: '2027-13' }, 'month'], [{ name: 'a/b' }, 'filename'], [{ name: '' }, 'filename'], [{ html: '' }, 'data'], [{ html: 'x'.repeat(14000001) }, 'data']]) assert.deepEqual(post(gs, msg(o)), { ok: false, error });
  assert.deepEqual(post(gs, msg()), { ok: true, pdf: true });
  assert.deepEqual(s.log.files.map((f) => [f.folder, f.name]), [['Ad-Hoc Templates', 'Lunch: Q&A "soon".html'], ['Ad-Hoc Templates', 'Lunch: Q&A "soon".pdf']]);
  const kept = /id="board-message">([\s\S]*)<\/script>$/.exec(s.log.files[0].data)[1];
  assert.doesNotMatch(kept, /</);
  assert.deepEqual(JSON.parse(kept), { name: '</script><b>' });
  assert.doesNotMatch(s.log.files[1].data, /board-message/);

  const folder = home.sub[0], old = folder.createFile(s.g.Utilities.newBlob('old', 'text/html', 'Lunch: Q&A "soon".html'));
  folder.files.push(old);
  post(gs, msg());
  assert.equal(old.trashed, true);

  for (const [kind, month] of [['newsletter', '2027-01'], ['newsletter', '2027-01'], ['newsletter', '2027-12'], ['announcement', '2028-02']]) assert.equal(post(gs, msg({ kind, month, name: '2027-01-05 News', data: '' })).ok, true);
  const tree = (f) => (f.sub.length ? { [f.name]: f.sub.map(tree) } : f.name);
  assert.deepEqual(home.sub.map(tree), ['Ad-Hoc Templates', { Newsletters: [{ 2027: ['01 January', '12 December'] }] }, { 'Ad-Hoc Announcements': [{ 2028: ['02 February'] }] }]);
  const make = s.g.Utilities.newBlob;
  s.g.Utilities.newBlob = (...a) => ({ ...make(...a), getAs() { throw new Error('conversion'); } });
  s.g.console = { warn() {} };
  const n = s.log.files.length;
  assert.deepEqual(post(loadGs(['checkin.gs'], s.g), msg({ name: 'No PDF' })), { ok: true, pdf: false });
  assert.deepEqual(s.log.files.slice(n).map((f) => f.name), ['No PDF.html']);
});

test('email-copies op: lists the saved messages in the two folders and reads one of them, and no other file', () => {
  const s = makeServices(new FakeSpreadsheet({}), { props: { DRAFT_API_KEY: 'send-key' } });
  const home = s.g.DriveApp.createFolder('Any name');
  s.g.PropertiesService.getScriptProperties().setProperty('EMAILS_FOLDER_ID', home.getId());
  const gs = loadGs(['checkin.gs'], s.g);
  const ask = (o) => post(gs, { op: 'email-copies', key: 'send-key', ...o });
  assert.deepEqual(ask(), { ok: true, files: [] });
  const file = (o) => post(gs, { op: 'file-email', key: 'send-key', html: '<html><body>Hi</body></html>', ...o });
  file({ kind: 'template', name: 'Tour', data: '{"name":"Tour <1>"}' });
  file({ kind: 'newsletter', month: '2027-01', name: 'January', data: '{"name":"January"}' });
  file({ kind: 'newsletter', month: '2027-01', name: '2027-01-05 News' });
  file({ kind: 'announcement', month: '2027-01', name: 'Not a template' });
  // the fake folders record files in one log; put each in its folder
  const put = (folder, i) => { const f = folder.createFile(s.g.Utilities.newBlob(s.log.files[i].data, '', s.log.files[i].name)); folder.files.push(f); return f; };
  const at = (...names) => names.reduce((f, n) => f.sub.find((x) => x.name === n), home);
  const tour = put(at('Ad-Hoc Templates'), 0);
  put(at('Ad-Hoc Templates'), 1);
  const jan = put(at('Newsletters', '2027', '01 January'), 2);
  put(at('Newsletters', '2027', '01 January'), 4);
  const other = put(at('Ad-Hoc Announcements', '2027', '01 January'), 6), top = put(home, 0);
  assert.deepEqual(ask().files, [{ id: jan.id, name: 'January', folder: 'Newsletters > 2027 > 01 January' }, { id: tour.id, name: 'Tour', folder: 'Ad-Hoc Templates' }].sort((a, b) => home.sub.findIndex((x) => a.folder.startsWith(x.name)) - home.sub.findIndex((x) => b.folder.startsWith(x.name))));
  assert.deepEqual(JSON.parse(ask({ id: tour.id }).data), { name: 'Tour <1>' });
  for (const id of [other.id, top.id, 'file-elsewhere']) assert.equal(ask({ id }).ok, false);
  tour.data = '<html></html>';
  assert.deepEqual(ask({ id: tour.id }), { ok: false, error: 'the file holds no saved message' });
  tour.trashed = true;
  assert.equal(ask({ id: tour.id }).ok, false);
});

test('file-backup op: one private folder found by ID, the newest eight weeks kept, headshots in their own folder', () => {
  const props = { DRAFT_API_KEY: 'send-key' };
  const s = makeServices(new FakeSpreadsheet({}), { props });
  s.g.console = { warn() {} };
  const gs = loadGs(['checkin.gs'], s.g);
  const msg = (o) => ({ op: 'file-backup', key: 'send-key', kind: 'week', name: 'Website backup 2027-03-08.json', data: '[{"key":"a","value":"1"}]', ...o });
  for (const [o, error] of [[{ key: 'x' }, 'key'], [{ kind: 'x' }, 'kind'], [{ name: 'notes.json' }, 'filename'], [{ data: '' }, 'data'], [{ data: 'x'.repeat(14000001) }, 'data'],
    [{ kind: 'headshot', name: '../a.png' }, 'filename'], [{ kind: 'headshot', name: 'SPK-1.html' }, 'filename'], [{ kind: 'headshot', name: 'SPK-1.png', data: '<b>' }, 'data']]) assert.deepEqual(post(gs, msg(o)), { ok: false, error });
  assert.equal(props.BACKUP_FOLDER_ID, undefined, 'a refused file makes no folder');

  const folder = s.g.DriveApp.createFolder('Any name');
  props.BACKUP_FOLDER_ID = folder.getId();
  assert.deepEqual(post(gs, msg()), { ok: true });
  assert.equal(s.log.files.at(-1).folder, 'Any name');
  const add = (name) => { const f = folder.createFile(s.g.Utilities.newBlob('x', '', name)); folder.files.push(f); return f; };
  const weeks = ['2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25', '2027-02-01', '2027-02-08', '2027-02-15', '2027-02-22', '2027-03-01', '2027-03-08'].map((d) => add(`Website backup ${d}.json`));
  const mine = add('My notes.txt');
  assert.equal(post(gs, msg({ name: 'Website backup 2027-03-15.json' })).ok, true);
  assert.deepEqual(weeks.map((f) => f.trashed), [true, true, ...Array(8).fill(false)]);
  assert.equal(mine.trashed, false);

  assert.equal(post(gs, msg({ kind: 'headshot', name: 'SPK-1a2b.jpg', data: 'QUJD' })).ok, true);
  assert.deepEqual([s.log.files.at(-1).folder, s.log.files.at(-1).name], ['Speaker Headshots', 'SPK-1a2b.jpg']);
  assert.equal(s.log.folders.includes('Website Backup'), false);
  folder.trashed = true;
  assert.equal(post(gs, msg()).ok, true);
  assert.equal(post(gs, msg()).ok, true);
  assert.equal(s.log.folders.filter((f) => f === 'Website Backup').length, 1);
  assert.notEqual(props.BACKUP_FOLDER_ID, folder.getId(), 'never saved into the trash');
});

test('the Worker sends through the same check-in web app as officers.yml', () => {
  const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');
  const site = /^checkin_url:\s*"([^"]*)"/m.exec(read('officers.yml'))[1];
  assert.equal(/^CHECKIN_URL = "([^"]*)"/m.exec(read('worker/wrangler.toml'))[1], site);
});

test('bulk-draft op: Worker key only, whole list in Bcc through the Gmail API, pictures inline, a retry adds nothing', () => {
  const s = makeServices(new FakeSpreadsheet({}), { props: { DRAFT_API_KEY: 'k1', ATTENDEES_PASSPHRASE: 'pass' } });
  const made = [];
  let code = 200;
  s.g.ScriptApp = { getOAuthToken: () => 'token-1' };
  s.g.UrlFetchApp = { fetch: (url, o) => {
    assert.match(url, /^https:\/\/gmail\.googleapis\.com\/upload\/gmail\/v1\/users\/me\/drafts\?uploadType=media$/);
    assert.deepEqual([o.method, o.contentType, o.headers.Authorization], ['post', 'message/rfc822', 'Bearer token-1']);
    if (code === 200) made.push({ raw: String(o.payload) });
    return { getResponseCode: () => code, getContentText: () => JSON.stringify(code === 200 ? { id: 'r' + made.length, message: { id: 'm1', threadId: 't' + made.length } } : { error: 'no' }) };
  } };
  const gs = loadGs(['checkin.gs'], s.g);
  const bcc = Array.from({ length: 120 }, (_, i) => `m${i}@nv.gov`);
  const png = Buffer.from('PNGDATA').toString('base64');
  const ask = (o) => post(gs, { op: 'bulk-draft', key: 'k1', id: 'request-1', to: 'chair@gmail.com', bcc, subject: 'News', body: 'Hi', htmlBody: '<p>Hi</p>', ...o });

  const passHash = crypto.createHash('sha256').update('apwa-checkin:pass').digest('hex');
  assert.equal(ask({ key: passHash }).error, 'key');
  assert.equal(ask({ bcc: ['not an address'] }).error, 'bcc');
  assert.equal(ask({ to: '' }).error, 'to');
  assert.equal(ask({ inline: [{ cid: 'x', type: 'text/html', data: png }] }).error, 'inline');
  assert.equal(made.length, 0);

  code = 413;
  assert.match(ask({}).error, /too large/);
  code = 200;
  const subject = 'Nevada news — a long subject with an accent é and more';
  const r = ask({ bcc: [...bcc, 'M1@nv.gov', 'bad\r\nBcc: x@y.com'], subject, inline: [{ cid: 'headshot', type: 'image/png', data: png }] });
  assert.deepEqual(r, { ok: true, draftId: 'r1', threadId: 't1', count: 120 });
  const raw = made[0].raw, head = raw.slice(0, raw.indexOf('\r\n\r\n'));
  assert.match(head, /^To: chair@gmail\.com\r\nBcc: m0@nv\.gov,\r\n m1@nv\.gov,/);
  assert.equal(head.match(/@nv\.gov/g).length, 120);
  assert.doesNotMatch(head, /x@y\.com/);
  const words = [...head.matchAll(/=\?UTF-8\?B\?([^?]*)\?=/g)];
  assert.ok(words.every((w) => w[0].length <= 75));
  assert.equal(words.map((w) => Buffer.from(w[1], 'base64').toString('utf8')).join(''), subject);
  assert.match(raw, /Content-Type: image\/png\r\nContent-Transfer-Encoding: base64\r\nContent-ID: <headshot>/);

  // The board on To, with a calendar event
  const cal = { filename: 'Board Meeting.ics', method: 'REQUEST', data: Buffer.from('BEGIN:VCALENDAR').toString('base64') };
  assert.equal(ask({ id: 'request-0', attachments: [{ ...cal, filename: 'x"\r\n.ics' }] }).error, 'attachment');
  assert.equal(ask({ id: 'request-0', line: 'to', bcc: ['a@nv.gov', 'b@nv.gov'], attachments: [cal], inline: [{ cid: 'headshot', type: 'image/png', data: png }] }).ok, true);
  const withCal = made.pop().raw;
  assert.match(withCal, /^To: a@nv\.gov,\r\n b@nv\.gov\r\nSubject: News\r\nMIME-Version: 1\.0\r\nContent-Type: multipart\/mixed/);
  assert.doesNotMatch(withCal, /^Bcc/m);
  assert.equal(ask({ id: 'request-00', attachments: [{ filename: 'run.exe', data: 'AAAA' }] }).error, 'attachment');
  assert.equal(ask({ id: 'request-00', attachments: [{ filename: 'Agenda.pdf', data: 'JVBERg==' }, cal] }).ok, true);
  assert.match(made.pop().raw, /Content-Type: application\/pdf; name="Agenda\.pdf"/);
  assert.match(withCal, /Content-Type: application\/ics; name="Board Meeting\.ics"/, 'a type that shows when the draft is opened');
  assert.doesNotMatch(withCal, /text\/calendar/);
  s.g.PropertiesService.getScriptProperties().deleteProperty('BULK_DRAFT_LAST');
  ask({ subject });

  assert.equal(ask({ subject }).repeat, true);
  assert.equal(made.length, 2);
  assert.equal(ask({ id: 'request-2' }).draftId, 'r3');
  assert.equal(s.log.sent.length, 0);
});

test('newsletter-kit op: signature and pictures from the Newsletter Images folder, large ones as Drive thumbnails', () => {
  const folderId = 'folder_0123456789012345678901234567';
  const members = new FakeSpreadsheet({ Newsletter: [['Setting', 'Value'], ['Images folder', 'https://drive.google.com/drive/folders/' + folderId]] });
  const s = makeServices(members, { props: { DRAFT_API_KEY: 'k1' }, gmailSendAs: [{ isDefault: true, signature: '<b>Pat</b>' }] });
  const pic = (name, size, thumb = 10) => ({
    getName: () => name, getSize: () => size, getId: () => name,
    getBlob: () => ({ getBytes: () => Buffer.alloc(size), getContentType: () => 'image/png' }),
    getThumbnail: () => (thumb ? { getBytes: () => Buffer.alloc(thumb, 1), getContentType: () => 'image/jpeg' } : null),
  });
  const iter = (list) => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; };
  const logos = { getFiles: () => iter([pic('Wilson Eng.png', 20), pic('Huge Co.png', 300 * 1024, 0)]) };
  s.g.ScriptApp = { getOAuthToken: () => 't' };
  s.g.UrlFetchApp = { fetch: (url) => (/thumbnail\?sz=w360&id=Headshot\.png$/.test(url)
    ? { getResponseCode: () => 200, getBlob: () => ({ getBytes: () => Buffer.alloc(5, 2), getContentType: () => 'image/gif' }) }
    : { getResponseCode: () => 404, getBlob: () => null }) };
  s.folders[folderId] = { getFiles: () => iter([pic('Headshot.png', 300 * 1024), pic('Signature.png', 30)]), getFoldersByName: () => iter([logos]) };
  const gs = loadGs(['checkin.gs'], s.g);
  const ask = (o) => post(gs, { op: 'newsletter-kit', key: 'k1', ...o });

  assert.equal(ask({ key: 'no' }).error, 'key');
  assert.deepEqual(ask({}), { ok: true, signature: '<b>Pat</b>', headshot: null, penned: null, logos: {}, skipped: [] });
  const kit = ask({ pictures: true, logos: ['Wilson Eng', 'Huge Co', 'No Logo LLC'] });
  assert.equal(kit.headshot.type, 'image/jpeg');
  assert.equal(kit.penned.type, 'image/png');
  assert.deepEqual(Object.keys(kit.logos), ['Wilson Eng']);
  assert.deepEqual(kit.skipped, ['Huge Co.png']);
  // No small copy from Drive's own call: its web address is tried. Two pictures with one name: the smaller is used.
  s.folders[folderId].getFiles = () => iter([pic('Headshot.png', 300 * 1024, 0)]);
  assert.equal(ask({ pictures: true }).headshot.type, 'image/gif');
  s.folders[folderId].getFiles = () => iter([pic('Headshot.png', 100), pic('Headshot.png', 300 * 1024, 0)]);
  assert.equal(ask({ pictures: true }).headshot.type, 'image/png');
  s.folders[folderId].getFiles = () => { throw new Error('no access'); };
  assert.deepEqual([ask({ pictures: true }).ok, ask({ pictures: true }).signature], [true, '<b>Pat</b>']);
});

test('checkin.gs and certificates.gs share the APWA Check-In project: no name is used twice, and setup() asks for Google Docs', () => {
  const names = (f) => [...fs.readFileSync(path.join(REPO, 'build', f), 'utf8').matchAll(/^(?:function|const|let|var|class)\s+([\w$]+)/gm)].map((m) => m[1]);
  const inBoth = names('checkin.gs').filter((n) => names('certificates.gs').includes(n));
  assert.deepEqual(inBoth, []);
  const s = makeServices(new FakeSpreadsheet({}), { props: { ATTENDEES_PASSPHRASE: 'pw' } });
  const opened = [], open = s.g.DocumentApp.openById;
  s.g.DocumentApp.openById = (id) => { opened.push(id); return open(id); };
  const gs = loadGs(['checkin.gs', 'certificates.gs'], s.g);
  gs.setup();
  assert.ok(s.log.logs.some((l) => /Certificates: .*Set up certificates/.test(l)), 'says when the menu setup was never run');
  gs.certSetSetting_('Template document', 'https://docs.google.com/document/d/' + s.tpl.id + '/edit');
  gs.setup();
  assert.deepEqual(opened, [s.tpl.id]);
  assert.ok(s.log.logs.some((l) => /Certificates: ready/.test(l)));
});
