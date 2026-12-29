// APWA Northern Branch - shared check-in for the cards app (Attendees tab).
// Paste this whole file into a new project at script.google.com (signed in as the chapter account),
// or into the Sheet's Extensions > Apps Script. Either works; it opens the Sheet by its ID.
// Setup: Project Settings > Script properties > add ATTENDEES_PASSPHRASE (same as the GitHub secret; it only reads
// the sponsor list for the table tents) and DRAFT_API_KEY (same as the Worker secret; everything else needs it).
// Optional script properties: SPONSOR_EMAIL (the sponsor contact) and TURNSTILE_SECRET (the Cloudflare Turnstile
// secret key: turns on the spam check of the public forms; see FORM_MIN_MS below and README: Spam check).
// Deploy > New deployment > Web app, Execute as: Me, Who has access: Anyone.
// Requests need one of those keys, except the public forms on the site: the listserv sign-up (always confirmed
// by email first), the sponsor inquiry and the luncheon feedback.
// In Apps Script this lives in the "APWA Check-In" project at script.google.com (My Projects), in the file named CheckIn.gs.
// After pasting a newer copy of this file: Deploy > Manage deployments > pencil > Version: New version > Deploy.
// That keeps the same web app address, so checkin_url in officers.yml does not change.

const SHEET_ID = '1qJgdiyGR8y0LRa0UboV7UNMiLTg_xjlleGPmR8AGEtY';   // the chapter's check-in Google Sheet
const SHEET_CHECKINS = 'Check-ins';
const SHEET_ROSTER = 'Attendees';
const CK_HEAD = ['Event ID', 'Event', 'Attendee ID', 'Name', 'Checked in', 'By', 'At', 'Updated'];
const RO_HEAD = ['Reg #', 'Event', 'Date', 'Attendee', 'Additional attendees', 'Seats', 'Ticket', 'Dietary', 'Bought by', 'Email', 'Phone', 'Registered', 'Checked in', 'By', 'At', 'Attendee ID', 'Event ID'];

function propSheetId_(key, fallback) {
  return PropertiesService.getScriptProperties().getProperty(key) || fallback;
}
function hex_(bytes) { return bytes.map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join(''); }
function sha256Hex_(s) { return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8)); }
function constEq_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function keyOk_(k) {
  const p = PropertiesService.getScriptProperties().getProperty('ATTENDEES_PASSPHRASE') || '';
  if (!p || !k) return false;
  return constEq_(sha256Hex_('apwa-checkin:' + p), String(k));
}
// Everything that reads or changes chapter data needs the Worker's own key: the passphrase is not enough.
function sendKeyOk_(k) {
  const p = PropertiesService.getScriptProperties().getProperty('DRAFT_API_KEY') || '';
  if (!p || typeof k !== 'string' || !k) return false;
  return constEq_(sha256Hex_(p), sha256Hex_(k));
}
// Square and other outside text written to a Sheet: a leading = + - @ would make it a formula (or mangle a +1 phone).
function sheetText_(x) { return typeof x === 'string' && /^[=+\-@]/.test(x) ? "'" + x : x; }
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function sheet_(name, head, book) {
  const ss = book || SpreadsheetApp.openById(propSheetId_('CHECKIN_SHEET_ID', SHEET_ID));
  let sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); sh.appendRow(head); sh.setFrozenRows(1); sh.getRange(1, 1, 1, head.length).setFontWeight('bold'); return sh; }
  // Header row deleted or cleared: put it back (above the data if row 1 holds data), so nothing is skipped.
  const first = sh.getRange(1, 1, 1, head.length).getValues()[0];
  if (String(first[0]).trim() !== head[0]) {
    if (first.some(function (v) { return v !== '' && v != null; })) sh.insertRowBefore(1);
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    sh.setFrozenRows(1);
  } else if (sh.getLastColumn() < head.length) sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
  return sh;
}

function doGet() { return out_({ ok: true, service: 'apwa-checkin' }); }

function doPost(e) {
  try { return handle_(e); } catch (err) { return out_({ ok: false, error: 'server: ' + (err && err.message || err) }); }
}

function handle_(e) {
  let b;
  try { b = JSON.parse(e.postData.contents); } catch (_) { return out_({ ok: false, error: 'bad request' }); }
  if (LS_OPS[b.op]) return listserv_(b);   // public: listserv sign-up, confirmed by email
  if (b.op === 'sp-inquire') return locked_(function () { return spInquire_(b); });   // public: sponsor inquiry form
  if (b.op === 'fb-send') return locked_(function () { return fbSend_(b); });          // public: luncheon feedback form
  if (b.op === 'draft-email') {
    if (!sendKeyOk_(b.key)) return out_({ ok: false, error: 'key' });
    return locked_(function () { return draftEmail_(b); });
  }
  if (b.op === 'send-email') {
    if (!sendKeyOk_(b.key)) return out_({ ok: false, error: 'key' });
    return locked_(function () { return sendEmail_(b); });
  }
  if (b.op === 'bulk-draft') {
    if (!sendKeyOk_(b.key)) return out_({ ok: false, error: 'key' });
    return locked_(function () { return bulkDraft_(b); });
  }
  if (b.op === 'newsletter-kit') {
    if (!sendKeyOk_(b.key)) return out_({ ok: false, error: 'key' });
    return out_(newsletterKit_(b));
  }
  if (b.op === 'file-invoice') {
    if (!sendKeyOk_(b.key)) return out_({ ok: false, error: 'key' });
    return locked_(function () { return fileInvoice_(b); });
  }
  if (b.op === 'file-logo') {
    if (!sendKeyOk_(b.key)) return out_({ ok: false, error: 'key' });
    return locked_(function () { return fileLogo_(b); });
  }
  if (b.op === 'file-email') {
    if (!sendKeyOk_(b.key)) return out_({ ok: false, error: 'key' });
    return locked_(function () { return fileEmail_(b); });
  }
  if (b.op === 'email-copies') {
    if (!sendKeyOk_(b.key)) return out_({ ok: false, error: 'key' });
    return out_(emailCopies_(b));
  }
  if (b.op === 'file-backup') {
    if (!sendKeyOk_(b.key)) return out_({ ok: false, error: 'key' });
    return locked_(function () { return fileBackup_(b); });
  }
  if (/^cert-/.test(String(b.op || ''))) {   // PDH certificates, from the board page (build/certificates.gs, in this project too)
    if (!sendKeyOk_(b.key)) return out_({ ok: false, error: 'key' });
    return locked_(function () { return certBoard_(b); });
  }
  if (/^agenda-/.test(String(b.op || ''))) {   // board meeting agendas, from the board page (build/agenda.gs, in this project too)
    if (!sendKeyOk_(b.key)) return out_({ ok: false, error: 'key' });
    return locked_(function () { return agendaBoard_(b); });
  }
  if (b.op === 'sp-list') {   // for the table tents (build/sponsors.mjs): the only thing the passphrase opens
    if (!keyOk_(b.key)) return out_({ ok: false, error: 'key' });
    return out_({ ok: true, sponsors: spList_() });
  }
  if (!sendKeyOk_(b.key)) return out_({ ok: false, error: 'key' });
  if (b.op === 'get') return out_({ ok: true, checks: read_(b.event), now: new Date().toISOString() });
  if (b.op === 'sp-board') return out_({ ok: true, sponsors: spBoard_(), statuses: SP_STATUSES });
  if (b.op === 'fb-board') return out_({ ok: true, luncheons: fbBoard_() });
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (b.op === 'set') { (b.changes || []).forEach(set_); return out_({ ok: true, checks: read_(b.event), now: new Date().toISOString() }); }
    if (b.op === 'sp-status') return out_(spStatus_(b));
    if (b.op === 'roster') { roster_(b.events || []); return out_({ ok: true }); }
  } finally { lock.releaseLock(); }
  return out_({ ok: false, error: 'op' });
}

function read_(eventId) {
  const v = sheet_(SHEET_CHECKINS, CK_HEAD).getDataRange().getValues();
  const out = {};
  for (let i = 1; i < v.length; i++) if (String(v[i][0]) === String(eventId)) {
    const at = lsDate_(v[i][6]);
    out[v[i][2]] = { in: v[i][4] === true, by: v[i][5], at: at ? at.toISOString() : String(v[i][6] || '') };
  }
  return out;
}

function set_(c) {
  if (!c || !c.event || !c.id) return;
  const sh = sheet_(SHEET_CHECKINS, CK_HEAD);
  const v = sh.getDataRange().getValues();
  const at = new Date(c.at || Date.now());
  // Unticking clears By and At; Updated keeps the time of the latest tap so the newest one wins.
  const row = [String(c.event), sheetText_(String(c.eventName || '')), String(c.id), sheetText_(String(c.name || '')), !!c.in, c.in ? sheetText_(String(c.by || '')) : '', c.in ? at : '', at];
  for (let i = 1; i < v.length; i++) {
    if (String(v[i][0]) === String(c.event) && String(v[i][2]) === String(c.id)) {
      const last = lsDate_(v[i][7]) || lsDate_(v[i][6]);
      const prev = last ? last.getTime() : 0;
      if (at.getTime() < prev) return;   // an older tap arrived late; the newer one stands
      sh.getRange(i + 1, 1, 1, row.length).setValues([row]);
      markRoster_(c.event, c.id, row);
      return;
    }
  }
  sh.appendRow(row);
  markRoster_(c.event, c.id, row);
}

function markRoster_(eventId, id, row) {
  if (!row) return;
  const sh = SpreadsheetApp.openById(propSheetId_('CHECKIN_SHEET_ID', SHEET_ID)).getSheetByName(SHEET_ROSTER);
  if (!sh) return;
  const v = sh.getDataRange().getValues();
  for (let i = 1; i < v.length; i++) if (String(v[i][15]) === String(id) && String(v[i][16]) === String(eventId)) {
    sh.getRange(i + 1, 13, 1, 3).setValues([[row[4] ? 'Yes' : '', row[4] ? row[5] : '', row[4] ? row[6] : '']]);
    return;
  }
}

function roster_(events) {
  const sh = sheet_(SHEET_ROSTER, RO_HEAD);
  const rows = [];
  events.forEach(function (ev) {
    const checks = read_(ev.id);
    // Reg # = order of registration for that event (1 = first to register), same as the app.
    (ev.rows || []).slice().sort(function (a, b) { return String(a.created || '').localeCompare(String(b.created || '')) || String(a.id).localeCompare(String(b.id)); })
    .forEach(function (r, i) {
      const c = checks[r.id] || {};
      rows.push([i + 1, ev.name, ev.when, r.name, r.extra, r.qty, r.type, r.dietary, r.buyer, r.email, r.phone, r.created ? new Date(r.created) : '',
        c.in ? 'Yes' : '', c.in ? c.by : '', c.in && c.at ? new Date(c.at) : '', r.id, ev.id]);
    });
  });
  // Rows of events no longer listed (past luncheons) are kept, so names and emails stay for PDH certificates.
  // Every text cell is guarded, kept rows too: Sheets hands back a quoted '=... as =... and it would become a formula.
  const all = rosterKeep_(sh.getDataRange().getValues(), events.map(function (ev) { return ev.id; }), RO_HEAD.length).concat(rows)
    .map(function (r) { return r.map(sheetText_); });
  sh.clearContents();
  sh.getRange(1, 1, 1, RO_HEAD.length).setValues([RO_HEAD]).setFontWeight('bold');
  if (all.length) sh.getRange(2, 1, all.length, RO_HEAD.length).setValues(all);
  sh.setFrozenRows(1);
}

// Existing Attendees rows whose event is not in this update (Event ID is the last column), padded to width.
// Works whether or not the header row is still there (a deleted header must not drop past events).
function rosterKeep_(old, ids, width) {
  if (!old.length) return [];
  const start = String(old[0][0]).trim() === 'Reg #' ? 1 : 0;
  const listed = {};
  ids.forEach(function (id) { listed[String(id)] = true; });
  return old.slice(start).filter(function (r) { const id = String(r[16] || ''); return id && !listed[id]; })
    .map(function (r) { const x = r.slice(0, width); while (x.length < width) x.push(''); return x; });
}

// ---- Listserv sign-up --------------------------------------------------------------------------
// The join page (cards site /join/) posts here. The list is the "APWA Members" Google Sheet: its Members
// tab (Name, E-mail Address) is the listserv, and its Paste List tab joins the addresses for a Bcc line.
// Nobody is added or removed until they click the link emailed to that address, so no one can sign up or
// remove someone else. Then a confirmed join adds a row to Members and a confirmed leave deletes it.
// Its "Sign-ups" tab logs every request (and holds the pending links). Emails go out from the account that
// deployed this web app (APWANN.Chair@gmail.com), which must be able to edit the APWA Members Sheet.
const MEMBERS_SHEET_ID = '1Ha6D1zCwZEp1rypwvt-6jpFk8ejrT2jIsUtbneHSN6c';   // the "APWA Members" Google Sheet
const SHEET_MEMBERS = 'Members';
const SHEET_SIGNUPS = 'Sign-ups';
const MB_HEAD = ['Name', 'E-mail Address'];
const SU_HEAD = ['Email', 'Name', 'Organization', 'Request', 'Status', 'Requested', 'Done', 'Token'];
const SU_C = {}; SU_HEAD.forEach(function (h, i) { SU_C[h] = i; });
const LS_PAGE = 'https://apwann.org/join/';
const LS_FROM = 'APWA Northern Nevada Branch';
const LS_LINK_DAYS = 7;       // a confirmation link works this long
const LS_RESEND_MIN = 10;     // at most one email per address in this many minutes
const LS_DAILY_MAX = 80;      // at most this many sign-up emails a day (Gmail allows 100 for scripts)
const LS_OPS = { 'ls-join': 1, 'ls-leave': 1, 'ls-confirm': 1, 'ls-bye': 1 };

function lsEmail_(s) {
  s = String(s || '').trim().toLowerCase();
  return s.length <= 254 && /^[^\s@<>(),;:"\[\]\\]+@[^\s@<>(),;:"\[\]\\]+\.[a-z]{2,}$/.test(s) ? s : '';
}
// Plain text, no control characters, and never a formula when written to a Sheet.
function lsClean_(s, n) {
  s = String(s || '').replace(/[\x00-\x1f\x7f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}
const LS_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;
function lsDate_(d) {
  if (Object.prototype.toString.call(d) === '[object Date]') return isNaN(d.getTime()) ? null : d;
  if (typeof d !== 'string') return null;
  const s = d.trim();
  if (!LS_ISO_RE.test(s)) return null;
  const dt = new Date(s);
  return isNaN(dt.getTime()) ? null : dt;
}
function lsIsDate_(d) { return !!lsDate_(d); }
function lsRecent_(d, minutes) { const dt = lsDate_(d); return !!dt && Date.now() - dt.getTime() < minutes * 60000; }
function lsToken_() { return Utilities.getUuid().replace(/-/g, '').toLowerCase(); }
function lsHtml_(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

function lsBook_() { return SpreadsheetApp.openById(propSheetId_('MEMBERS_SHEET_ID', MEMBERS_SHEET_ID)); }
function lsMembers_() {
  const sh = lsBook_().getSheetByName(SHEET_MEMBERS);
  if (!sh) throw new Error('the APWA Members Sheet has no "Members" tab');
  return sh;
}
function lsSignups_() {
  const ss = lsBook_();
  let sh = ss.getSheetByName(SHEET_SIGNUPS);
  if (!sh) { sh = ss.insertSheet(SHEET_SIGNUPS); sh.appendRow(SU_HEAD); sh.setFrozenRows(1); sh.getRange(1, 1, 1, SU_HEAD.length).setFontWeight('bold'); }
  return sh;
}
// Rows (1-based) on Members whose E-mail Address is this address.
function lsMemberRows_(sh, email) {
  const v = sh.getDataRange().getValues(), out = [];
  for (let i = 1; i < v.length; i++) if (lsEmail_(v[i][1]) === email) out.push(i + 1);
  return out;
}
// Daily caps on emails from public pages, so a flood of requests cannot use up the account's Gmail quota.
function mailOk_(prefix, max) {
  const p = PropertiesService.getScriptProperties();
  const k = prefix + Utilities.formatDate(new Date(), 'America/Los_Angeles', 'yyyy-MM-dd');
  const n = Number(p.getProperty(k) || 0);
  if (n >= max) return false;
  if (!n) p.getKeys().forEach(function (old) { if (old.indexOf(prefix) === 0 && old !== k) p.deleteProperty(old); });   // first of the day: drop earlier days' counters
  p.setProperty(k, String(n + 1));
  return true;
}
// Public forms: the hidden "website" field must stay empty, and the page sends how long the form was open (el, in ms).
// A post with no el or one faster than a person can fill the form is a script and is dropped quietly.
const FORM_MIN_MS = 2000;
function humanOk_(b) { return !b.website && Number(b.el) >= FORM_MIN_MS; }
// Cloudflare Turnstile spam check (README: Spam check). The pages send the widget's token as ts; it is checked here with
// the secret key in the script property TURNSTILE_SECRET (Project Settings > Script properties; never in the repository).
// No TURNSTILE_SECRET: the check is off and every form works without a token. To switch it off, delete the property.
// If Cloudflare cannot be reached (or answers with an error), the form goes through: the fill-time check above still applies.
const TS_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
function tsOk_(b) {
  const secret = PropertiesService.getScriptProperties().getProperty('TURNSTILE_SECRET') || '';
  if (!secret) return true;
  if (!b.ts) return false;
  let res;
  try {
    res = UrlFetchApp.fetch(TS_VERIFY_URL, { method: 'post', payload: { secret: secret, response: String(b.ts).slice(0, 2048) }, muteHttpExceptions: true });
  } catch (e) { console.warn('Turnstile: Cloudflare could not be reached, the form was let through'); return true; }
  const code = res.getResponseCode();
  if (code !== 200) { console.warn('Turnstile: Cloudflare answered HTTP ' + code + ', the form was let through'); return true; }
  let j;
  try { j = JSON.parse(res.getContentText()); } catch (_) { console.warn('Turnstile: unreadable answer from Cloudflare, the form was let through'); return true; }
  return !!j && j.success === true;
}
function lsMailOk_() { return mailOk_('LS_MAILS_', LS_DAILY_MAX); }
function lsMail_(to, subject, lines, link, button) {
  const text = lines.join('\n\n') + (link ? '\n\n' + button + ': ' + link : '') +
    '\n\nIf you did not ask for this, ignore this email; nothing changes.\n\nAPWA Northern Nevada Branch';
  const html = '<div style="font-family:Arial,sans-serif;font-size:15px;color:#14233F;max-width:520px">' +
    lines.map(function (l) { return '<p>' + lsHtml_(l) + '</p>'; }).join('') +
    (link ? '<p style="margin:24px 0"><a href="' + lsHtml_(link) + '" style="background:#1B3A6B;color:#fff;padding:12px 20px;border-radius:6px;text-decoration:none;font-weight:bold">' + lsHtml_(button) + '</a></p>' +
      '<p style="font-size:12px;color:#5A6882">Or open this link: ' + lsHtml_(link) + '</p>' : '') +
    '<p style="font-size:12px;color:#5A6882">If you did not ask for this, ignore this email; nothing changes.</p><p>APWA Northern Nevada Branch</p></div>';
  MailApp.sendEmail({ to: to, name: LS_FROM, subject: subject, body: text, htmlBody: html });
}

function listserv_(b) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (b.op === 'ls-join') return out_(lsRequest_(b, 'Join'));
    if (b.op === 'ls-leave') return out_(lsRequest_(b, 'Leave'));
    return out_(lsConfirm_(b.token, b.op === 'ls-bye' ? 'Leave' : 'Join'));
  } finally { lock.releaseLock(); }
}

// A join or leave request: checks, then a Pending row on Sign-ups and an email with the link.
function lsRequest_(b, kind) {
  if (!humanOk_(b)) return { ok: true };                       // filled-in hidden field or too fast: a bot
  if (!tsOk_(b)) return { ok: false, error: 'check' };          // Turnstile spam check failed (only when TURNSTILE_SECRET is set)
  const email = lsEmail_(b.email);
  if (!email) return { ok: false, error: 'email' };
  const name = kind === 'Join' ? lsClean_(b.name, 100) : '', org = kind === 'Join' ? lsClean_(b.org, 120) : '';
  if (kind === 'Join' && !name) return { ok: false, error: 'name' };
  const member = lsMemberRows_(lsMembers_(), email).length > 0;
  if (kind === 'Leave' && !member) return { ok: true };              // same answer as for a member: the page does not reveal who is on the list
  const su = lsSignups_(), v = su.getDataRange().getValues();
  for (let i = v.length - 1; i >= 1; i--) {
    // The same kind only: someone who joined by mistake can ask to leave right away.
    if (lsEmail_(v[i][SU_C.Email]) !== email || v[i][SU_C.Request] !== kind || ['Pending', 'Already'].indexOf(v[i][SU_C.Status]) < 0) continue;
    if (lsRecent_(v[i][SU_C.Requested], LS_RESEND_MIN)) return { ok: true };   // an email went out minutes ago
  }
  if (!lsMailOk_()) return { ok: false, error: 'busy' };
  // Already a member: the page gives the usual answer (it must not reveal who is on the list); the address is told by email.
  if (kind === 'Join' && member) {
    su.appendRow([email, name, org, kind, 'Already', new Date(), new Date(), '']);
    return lsSend_(su, email, 'You are already on the APWA Northern Nevada Branch listserv',
      ['Hello ' + name.replace(/^'/, '') + ',', 'Someone (probably you) asked to add this address to the APWA Northern Nevada Branch listserv. It is already on the list, so nothing changed and you will keep getting branch emails here.',
        'Not getting them? Check your spam folder. To stop them, use Leave the listserv: ' + LS_PAGE + '?leave'], null, '');
  }
  const token = lsToken_();
  su.appendRow([email, name, org, kind, 'Pending', new Date(), '', token]);
  const sent = kind === 'Join' ? lsSend_(su, email, 'Confirm: join the APWA Northern Nevada Branch listserv',
    ['Hello ' + name.replace(/^'/, '') + ',', 'Please confirm that you want to receive APWA Northern Nevada Branch updates, announcements and events at this address. The link works for ' + LS_LINK_DAYS + ' days.'],
    LS_PAGE + '?confirm=' + token, 'Yes, add me to the listserv')
    : lsSend_(su, email, 'Confirm: leave the APWA Northern Nevada Branch listserv',
    ['Hello,', 'Please confirm that you want to stop receiving APWA Northern Nevada Branch listserv emails at this address. The link works for ' + LS_LINK_DAYS + ' days.'],
    LS_PAGE + '?bye=' + token, 'Yes, remove me');
  if (!sent.ok) return sent;
  // An older pending request for this address stops working; only the newest link counts.
  for (let i = 1; i < v.length; i++) if (lsEmail_(v[i][SU_C.Email]) === email && v[i][SU_C.Status] === 'Pending') {
    su.getRange(i + 1, SU_C.Status + 1, 1, 1).setValues([['Replaced']]);
    su.getRange(i + 1, SU_C.Token + 1, 1, 1).setValues([['']]);
  }
  return sent;
}
// Sends the email for the request just added as the last row. When Gmail refuses it, the row says so and the page asks the
// person to try again; that row does not count for the LS_RESEND_MIN wait.
function lsSend_(su, to, subject, lines, link, button) {
  try { lsMail_(to, subject, lines, link, button); return { ok: true }; }
  catch (e) {
    console.warn('listserv: the email could not be sent: ' + (e && e.message));
    const r = su.getLastRow();
    su.getRange(r, SU_C.Status + 1, 1, 1).setValues([['Email failed']]);
    su.getRange(r, SU_C.Token + 1, 1, 1).setValues([['']]);
    return { ok: false, error: 'mail' };
  }
}

// The emailed link was clicked: add to or remove from Members.
function lsConfirm_(token, kind) {
  token = String(token || '').toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(token)) return { ok: false, error: 'link' };
  const su = lsSignups_(), v = su.getDataRange().getValues();
  let i = -1;
  for (let k = 1; k < v.length; k++) if (String(v[k][SU_C.Token] || '') === token) { i = k; break; }
  if (i < 1 || v[i][SU_C.Status] !== 'Pending' || v[i][SU_C.Request] !== kind) return { ok: false, error: 'link' };
  const req = lsDate_(v[i][SU_C.Requested]);
  if (!req || Date.now() - req.getTime() > LS_LINK_DAYS * 86400000) {
    su.getRange(i + 1, SU_C.Status + 1, 1, 1).setValues([['Expired']]);
    return { ok: false, error: 'expired' };
  }
  const email = lsEmail_(v[i][SU_C.Email]), mb = lsMembers_(), rows = lsMemberRows_(mb, email);
  // Cleaned again: Sheets returns the Sign-ups name '=... as =..., which would land on Members as a formula.
  if (kind === 'Join') { if (!rows.length) mb.appendRow([lsClean_(v[i][SU_C.Name], 100) || email, email]); }
  else rows.reverse().forEach(function (r) { mb.deleteRow(r); });   // bottom first, so row numbers stay right
  su.getRange(i + 1, SU_C.Status + 1, 1, 1).setValues([['Done']]);
  su.getRange(i + 1, SU_C.Done + 1, 1, 2).setValues([[new Date(), '']]);   // Done, Token
  return { ok: true, status: kind === 'Join' ? 'subscribed' : 'left' };
}

// ---- Sponsors -----------------------------------------------------------------------------------
// The sponsor page (cards site /sponsor/, opened by the Sponsor QR code) posts here. Each inquiry becomes a row on
// the Sponsors tab of the separate Sponsors List Google Sheet (Status: Inquiry) and an email to the sponsor contact, who replies to the sponsor
// directly. Move Status along by hand: Inquiry > Confirmed > Paid > Thanked (or Declined). Confirmed, Paid and
// Thanked sponsors show on that luncheon's table tents; Paid ones get a thank-you draft the morning after it (worker/src/sponsor-thanks.js).
// The sponsor contact is the script property SPONSOR_EMAIL (Project Settings > Script properties).
// The Sponsors List Sheet is its own file so it can be shared with the sponsor contact without sharing Luncheon
// Registration. The same ID is in worker/wrangler.toml; change both together.
const SPONSORS_SHEET_ID = '1F3WGE0UQ42WZNVtGKo1Q8JcibOosK-8LZQeV1667zzA';   // the "Sponsors List" Google Sheet
const SHEET_SPONSORS = 'Sponsors';
const SP_HEAD = ['Received', 'Company', 'Contact', 'Email', 'Phone', 'Luncheon', 'Event ID', 'Status', 'Amount', 'Logo', 'Notes', 'Thanked', 'Sponsor ID', 'Invoice ID'];
const SP_C = {}; SP_HEAD.forEach(function (h, i) { SP_C[h] = i; });
const SP_STATUSES = ['Inquiry', 'Confirmed', 'Paid', 'Thanked', 'Declined'];
const SP_CONTACT_DEFAULT = 'frankie.vigil@wilson-engineers.com';
const SP_DAILY_MAX = 30;

function locked_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return out_(fn()); } finally { lock.releaseLock(); }
}
function spBook_() { return SpreadsheetApp.openById(propSheetId_('SPONSORS_SHEET_ID', SPONSORS_SHEET_ID)); }
function spUrl_() { return 'https://docs.google.com/spreadsheets/d/' + propSheetId_('SPONSORS_SHEET_ID', SPONSORS_SHEET_ID) + '/edit'; }
function spSheet_() {
  const ss = spBook_();
  const existed = !!ss.getSheetByName(SHEET_SPONSORS);
  if (!existed) {   // a brand-new Sheet has one empty tab (Sheet1): use it rather than leave it lying around
    const tabs = ss.getSheets();
    if (tabs.length === 1 && tabs[0].getLastRow() === 0) tabs[0].setName(SHEET_SPONSORS);
  }
  const sh = sheet_(SHEET_SPONSORS, SP_HEAD, ss);
  if (!existed) {
    try {   // Status dropdown; not available in the offline test fakes
      const rule = SpreadsheetApp.newDataValidation().requireValueInList(SP_STATUSES, true).setAllowInvalid(false).build();
      sh.getRange(2, SP_C.Status + 1, 999, 1).setDataValidation(rule);
    } catch (e) { /* the dropdown is a convenience */ }
  }
  return sh;
}
function spContact_() {
  const e = lsEmail_(PropertiesService.getScriptProperties().getProperty('SPONSOR_EMAIL'));
  return e || SP_CONTACT_DEFAULT;
}

// Company names of Confirmed, Paid and Thanked sponsors, by Event ID (shown on that luncheon's table tents).
function spList_() {
  const sh = spBook_().getSheetByName(SHEET_SPONSORS), out = {};
  if (!sh) return out;
  const v = sh.getDataRange().getValues();
  for (let i = 1; i < v.length; i++) {
    const ev = String(v[i][SP_C['Event ID']] || '').trim(), co = String(v[i][SP_C.Company] || '').replace(/^'/, '').trim();
    if (!ev || !co || ['Confirmed', 'Paid', 'Thanked'].indexOf(String(v[i][SP_C.Status]).trim()) < 0) continue;
    const logo = String(v[i][SP_C.Logo] || '').trim();
    (out[ev] = out[ev] || []).push(/^https:\/\//.test(logo) ? { name: co, logoUrl: logo } : co);
  }
  return out;
}

// ---- Sponsor and feedback lists (ops sp-board, sp-status and fb-board; Worker key only) ----
// A row is named by when it arrived plus its email and luncheon id, so a row moved by sorting is still found.
function spRowKey_(r) {
  const at = r[SP_C.Received], dt = lsDate_(at);
  return (dt ? dt.getTime() : String(at)) + '|' + String(r[SP_C.Email] || '').trim().toLowerCase() + '|' + String(r[SP_C['Event ID']] || '').trim();
}
function spBoard_() {
  const sh = spBook_().getSheetByName(SHEET_SPONSORS), out = [];
  if (!sh) return out;
  const v = sh.getDataRange().getValues();
  const t = function (x) { return String(x == null ? '' : x).replace(/^'/, ''); };
  for (let i = 1; i < v.length; i++) {
    const r = v[i];
    if (!t(r[SP_C.Company])) continue;
    const rec = lsDate_(r[SP_C.Received]);
    out.push({ key: spRowKey_(r), company: t(r[SP_C.Company]), contact: t(r[SP_C.Contact]), email: t(r[SP_C.Email]), phone: t(r[SP_C.Phone]),
      luncheon: t(r[SP_C.Luncheon]), eventId: t(r[SP_C['Event ID']]), status: t(r[SP_C.Status]), amount: t(r[SP_C.Amount]),
      logo: t(r[SP_C.Logo]), notes: t(r[SP_C.Notes]),
      sponsorId: t(r[SP_C['Sponsor ID']]), invoiceId: t(r[SP_C['Invoice ID']]),
      received: rec ? rec.toISOString() : '' });
  }
  return out;
}
function spStatus_(b) {
  if (SP_STATUSES.indexOf(b.status) < 0) return { ok: false, error: 'status' };
  const sh = spBook_().getSheetByName(SHEET_SPONSORS);
  if (!sh) return { ok: false, error: 'missing' };
  const v = sh.getDataRange().getValues();
  for (let i = 1; i < v.length; i++) if (spRowKey_(v[i]) === String(b.row)) {
    sh.getRange(i + 1, SP_C.Status + 1).setValue(b.status);
    return { ok: true };
  }
  return { ok: false, error: 'missing' };
}
// Per luncheon: how many answered, the average ratings, comments and topics wanted. Names and emails stay in the Sheet.
function fbBoard_() {
  const sh = SpreadsheetApp.openById(propSheetId_('CHECKIN_SHEET_ID', SHEET_ID)).getSheetByName(SHEET_FEEDBACK), by = {}, order = [];
  if (!sh) return [];
  const v = sh.getDataRange().getValues();
  for (let i = 1; i < v.length; i++) {
    const r = v[i], id = String(r[1] || '') || String(r[2] || '');
    if (!id || !r[3]) continue;
    const e = by[id] || (by[id] = { id: id, name: String(r[2] || ''), n: 0, overall: 0, speaker: 0, sn: 0, comments: [], topics: [], last: '' });
    if (!by[id].n && order.indexOf(id) < 0) order.push(id);
    e.n++; e.overall += Number(r[3]);
    if (r[4] !== '' && r[4] != null) { e.speaker += Number(r[4]); e.sn++; }
    const wd = lsDate_(r[0]), when = wd ? wd.toISOString() : '';
    if (String(r[5] || '').trim()) e.comments.push({ at: when, overall: Number(r[3]), text: String(r[5]).replace(/^'/, '').trim() });
    if (String(r[6] || '').trim()) e.topics.push(String(r[6]).replace(/^'/, '').trim());
    if (when > e.last) e.last = when;
  }
  return order.map(function (id) {
    const e = by[id], r1 = function (x) { return Math.round(x * 10) / 10; };
    return { id: e.id, name: e.name, responses: e.n, overall: r1(e.overall / e.n), speaker: e.sn ? r1(e.speaker / e.sn) : null,
      comments: e.comments.slice(-50).reverse(), topics: e.topics.slice(-50).reverse(), last: e.last };
  }).sort(function (a, b) { return b.last.localeCompare(a.last); });
}

// Square event IDs are letters and digits only (build.mjs strips the rest), so nothing else can reach the Sheet.
function spEventId_(s) { return String(s || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 60); }

const SP_MAX_MONTHS = 2;   // luncheons one inquiry can ask for

function spInquire_(b) {
  if (!humanOk_(b)) return { ok: true };                 // filled-in hidden field or too fast: a bot
  if (!tsOk_(b)) return { ok: false, error: 'check' };    // Turnstile spam check failed (only when TURNSTILE_SECRET is set)
  const email = lsEmail_(b.email);
  if (!email) return { ok: false, error: 'email' };
  const name = lsClean_(b.name, 100), company = lsClean_(b.company, 120);
  if (!name) return { ok: false, error: 'name' };
  if (!company) return { ok: false, error: 'company' };
  const phone = lsClean_(b.phone, 40);
  // One row per luncheon chosen (at most SP_MAX_MONTHS); none chosen gives one row for "any".
  const ids = (Array.isArray(b.eventIds) ? b.eventIds : [b.eventId]).map(spEventId_).filter(String);
  const names = Array.isArray(b.eventIds) ? (Array.isArray(b.eventNames) ? b.eventNames : []) : [b.eventName];
  if (ids.length > SP_MAX_MONTHS) return { ok: false, error: 'months' };
  const picks = ids.length ? ids.map(function (id, i) { return { id: id, name: lsClean_(names[i], 120) }; }) : [{ id: '', name: '' }];
  const lunch = picks.map(function (x) { return x.name; }).filter(String).join('; ');
  const msg = lsClean_(b.message, 1000);
  const sh = spSheet_(), v = sh.getDataRange().getValues();
  const plain = function (s) { return String(s == null ? '' : s).replace(/^'/, ''); };   // Sheets returns text without its apostrophe
  // What this address sent in the last minutes: the same again is a double tap; anything else is a correction or an addition.
  const recent = [];
  for (let i = 1; i < v.length; i++) if (lsEmail_(v[i][SP_C.Email]) === email && lsRecent_(v[i][SP_C.Received], LS_RESEND_MIN)) recent.push({ row: i + 1, v: v[i] });
  const at = function (r, h) { return plain(r.v[SP_C[h]]); };
  const same = function (x) {
    return recent.some(function (r) {
      return at(r, 'Event ID') === x.id && at(r, 'Company') === plain(company) && at(r, 'Contact') === plain(name) && at(r, 'Phone') === plain(phone) && at(r, 'Notes') === plain(msg);
    });
  };
  if (picks.every(same)) return { ok: true };
  if (!mailOk_('SP_MAILS_', SP_DAILY_MAX)) return { ok: false, error: 'busy' };
  const rows = [];
  picks.forEach(function (x) {
    const old = recent.filter(function (r) { return at(r, 'Event ID') === x.id && at(r, 'Status') === 'Inquiry' && !at(r, 'Invoice ID'); })[0];
    if (old) {   // the same luncheon, not acted on yet: correct that row
      sh.getRange(old.row, SP_C.Company + 1, 1, 4).setValues([[company, name, email, phone]]);
      sh.getRange(old.row, SP_C.Notes + 1, 1, 1).setValues([[msg]]);
      rows.push(old.row);
      return;
    }
    const row = SP_HEAD.map(function () { return ''; });
    row[SP_C.Received] = new Date(); row[SP_C.Company] = company; row[SP_C.Contact] = name; row[SP_C.Email] = email;
    row[SP_C.Phone] = phone; row[SP_C.Luncheon] = x.name; row[SP_C['Event ID']] = x.id; row[SP_C.Status] = 'Inquiry'; row[SP_C.Notes] = msg;
    sh.appendRow(row);
    rows.push(sh.getLastRow());
  });
  const lines = ['A sponsorship inquiry came in from the APWA Northern Branch sponsor page:',
    'Company: ' + plain(company), 'Contact: ' + plain(name), 'Email: ' + email, 'Phone: ' + (plain(phone) || '(not given)'),
    'Luncheon: ' + (plain(lunch) || '(any)'), 'Message: ' + (plain(msg) || '(none)')].concat(recent.length ? ['They sent another inquiry a few minutes earlier; this one corrects it or adds to it.'] : [], [
    'Reply to this email to answer them. It is logged on the Sponsors List Sheet; move its Status along as it progresses: ' + spUrl_()]);
  try { MailApp.sendEmail({ to: spContact_(), replyTo: email, name: LS_FROM + ' website', subject: 'Sponsor inquiry: ' + plain(company),
    body: lines.join('\n'), htmlBody: '<div style="font-family:Arial,sans-serif;font-size:14px">' + lines.map(function (l) { return '<p>' + lsHtml_(l) + '</p>'; }).join('') + '</div>' }); }
  catch (e) {   // the inquiry is saved, so the sponsor gets the usual answer; the row says that nobody was told
    console.warn('sponsor inquiry: the contact could not be emailed: ' + (e && e.message));
    rows.forEach(function (r) { sh.getRange(r, SP_C.Notes + 1, 1, 1).setValues([[(msg ? msg + ' | ' : '') + 'Sponsor contact was not emailed']]); });
  }
  return { ok: true };
}

// ---- Feedback ------------------------------------------------------------------------------------
// The feedback page (cards site /feedback/, opened by the Feedback QR on the table tents and the link in the PDH
// certificate email) posts here. Each response is a row on the Feedback tab; Feedback summary shows the count and
// average ratings per luncheon. Name and email are optional. A response with an email address is also emailed to the
// chair and admin, since that person may want a reply; the board page (/board/#feedback) has a Reply button for it.
const SHEET_FEEDBACK = 'Feedback', SHEET_FB_SUMMARY = 'Feedback summary';
const FB_HEAD = ['Received', 'Event ID', 'Luncheon', 'Overall', 'Speaker/topic', 'Comment', 'Topics wanted', 'Name', 'Email'];
// Feedback that is not about a luncheon: the key goes in Event ID as "topic-<key>" (a Square ID never has a hyphen), the label
// in Luncheon, and Overall stays blank, which keeps it out of the averages.
const FB_TOPICS = { board: 'Branch board', website: 'Website', events: 'Other events and activities', other: 'Something else' };
const FB_DAILY_MAX = 300;
const FB_NOTIFY = 'apwann.chair@gmail.com', FB_NOTIFY_CC = 'apwann.admin@gmail.com', FB_NOTIFY_DAILY_MAX = 20;   // capped: Gmail's daily limit is shared with the sign-up emails
const FB_SUMMARY_FORMULA = '=QUERY(Feedback!A:I, "select C, count(D), avg(D), avg(E), max(A) where D is not null group by C order by max(A) desc ' +
  'label C \'Luncheon\', count(D) \'Responses\', avg(D) \'Overall (1-5)\', avg(E) \'Speaker/topic (1-5)\', max(A) \'Latest\'", 1)';

function fbSheet_() {
  const sh = sheet_(SHEET_FEEDBACK, FB_HEAD);
  const ss = SpreadsheetApp.openById(propSheetId_('CHECKIN_SHEET_ID', SHEET_ID));
  if (!ss.getSheetByName(SHEET_FB_SUMMARY)) ss.insertSheet(SHEET_FB_SUMMARY).getRange(1, 1).setFormula(FB_SUMMARY_FORMULA);
  return sh;
}
function fbRating_(x, required) {
  if (x === '' || x == null) return required ? null : '';
  const n = Number(x);
  return n >= 1 && n <= 5 && Math.floor(n) === n ? n : null;
}

function fbSend_(b) {
  if (!humanOk_(b)) return { ok: true };                 // filled-in hidden field or too fast: a bot
  if (!tsOk_(b)) return { ok: false, error: 'check' };    // Turnstile spam check failed (only when TURNSTILE_SECRET is set)
  const about = String(b.about || ''), topic = Object.prototype.hasOwnProperty.call(FB_TOPICS, about) ? FB_TOPICS[about] : '';   // anything else is a luncheon
  const overall = topic ? '' : fbRating_(b.overall, true), speaker = topic ? '' : fbRating_(b.speaker, false);
  if (overall === null || speaker === null) return { ok: false, error: 'rating' };
  if (topic && !lsClean_(b.comment, 1000)) return { ok: false, error: 'comment' };
  let email = '';
  if (String(b.email || '').trim()) { email = lsEmail_(b.email); if (!email) return { ok: false, error: 'email' }; }
  if (!mailOk_('FB_ROWS_', FB_DAILY_MAX)) return { ok: false, error: 'busy' };
  const lunch = topic || lsClean_(b.eventName, 120), comment = lsClean_(b.comment, 1000), topics = topic ? '' : lsClean_(b.topics, 300), name = lsClean_(b.name, 100);
  fbSheet_().appendRow([new Date(), topic ? 'topic-' + about : spEventId_(b.eventId), lunch, overall, speaker, comment, topics, name, email]);
  if (email) {
    try { fbNotify_(email, name, lunch, overall, comment, topics, topic); } catch (err) { console.warn('Feedback notice not sent: ' + (err && err.message || err)); }   // the response is already saved
  }
  return { ok: true };
}

function fbNotify_(email, name, lunch, overall, comment, topics, topic) {
  if (!mailOk_('FB_MAIL_', FB_NOTIFY_DAILY_MAX)) return;
  const plain = function (s) { return String(s || '').replace(/^'/, ''); };
  MailApp.sendEmail({ to: FB_NOTIFY, cc: FB_NOTIFY_CC, replyTo: email, name: LS_FROM + ' website', subject: (topic ? 'Feedback (' + topic + ') from ' : 'Luncheon feedback from ') + (plain(name) || email),
    body: ['Someone left their email with their ' + (topic ? '' : 'luncheon ') + 'feedback, so they may want a reply:',
      'Name: ' + (plain(name) || '(not given)'), 'Email: ' + email, topic ? 'About: ' + topic : 'Luncheon: ' + (plain(lunch) || '(not given)'),
      topic ? '' : 'Overall: ' + overall + '/5', 'Comment: ' + (plain(comment) || '(none)'), topic ? '' : 'Topics wanted: ' + (plain(topics) || '(none)'),
      'To answer, press Reply on the board page: https://apwann.org/board/#feedback'].filter(String).join('\n') });
}

// ---- Gmail draft op (authenticated: DRAFT_API_KEY only) ------------------------------------------
// Creates or updates a Gmail draft in the deploying account (APWANN.Chair@gmail.com). Never sends email.
// When eventKey is provided, stores DRAFT_ID_<eventKey> in Script Properties so regenerating updates in place.
function draftEmail_(b) {
  const subject = String(b.subject || '').replace(/[\r\n]+/g, ' ').trim();
  if (!subject) return { ok: false, error: 'subject' };
  const props = PropertiesService.getScriptProperties();
  const rawTo = (b.to != null && String(b.to).trim() !== '')
    ? String(b.to)
    : (props.getProperty('CHAPTER_SOCIAL_EMAIL') || '');
  let to = '';
  if (String(rawTo).trim() !== '') {
    const parts = String(rawTo).split(',').map(lsEmail_);
    if (parts.some(function (x) { return !x; })) return { ok: false, error: 'to' };
    to = parts.join(',');
  }
  const rawEventKey = b.eventKey == null ? '' : String(b.eventKey).trim();
  const eventKey = rawEventKey.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^_+|_+$/g, '').slice(0, 80);
  if (rawEventKey && !eventKey) return { ok: false, error: 'eventKey' };
  const body = String(b.body != null ? b.body : (b.text != null ? b.text : ''));
  const htmlBody = b.htmlBody != null ? String(b.htmlBody) : (b.html != null ? String(b.html) : '');
  const blobs = [];
  if (b.attachments != null) {
    if (!Array.isArray(b.attachments) || b.attachments.length > 10) return { ok: false, error: 'attachments' };
    for (let i = 0; i < b.attachments.length; i++) {
      const att = b.attachments[i];
      if (!att || typeof att !== 'object') return { ok: false, error: 'attachment' };
      const filename = String(att.filename || '').trim();
      if (!filename || filename.length > 120 || filename.indexOf('..') >= 0 || !/^[A-Za-z0-9 ._()-]+\.(png|ics)$/i.test(filename)) {
        return { ok: false, error: 'attachment-filename' };
      }
      const mimeType = String(att.mimeType || '').trim().toLowerCase();
      if (mimeType !== (/\.ics$/i.test(filename) ? 'text/calendar' : 'image/png')) return { ok: false, error: 'attachment-type' };
      const rawData = String(att.data != null ? att.data : (att.content != null ? att.content : '')).replace(/\s+/g, '');
      if (!rawData || rawData.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(rawData) || rawData.length > 14000000) {
        return { ok: false, error: 'attachment-data' };
      }
      blobs.push(Utilities.newBlob(Utilities.base64Decode(rawData), mimeType === 'text/calendar' ? 'application/ics' : mimeType, filename));   // Gmail's compose window hides text/calendar files
    }
  }
  // Gmail adds its signature only to messages started in Gmail, so add it here.
  const sig = draftSignature_();
  const text = sig ? body + '\n\n' + draftPlain_(sig) : body + (b.signoff ? '\n\n' + String(b.signoff) : '');
  const opts = { name: LS_FROM };
  if (sig) opts.htmlBody = (htmlBody || draftHtml_(body)) + '<br><br>' + sig;
  else if (htmlBody) opts.htmlBody = htmlBody + (b.signoff ? '<br><br>' + draftHtml_(b.signoff) : '');
  if (blobs.length) opts.attachments = blobs;
  if (b.replyTo != null && String(b.replyTo).trim() !== '') {
    const rt = lsEmail_(b.replyTo);
    if (!rt) return { ok: false, error: 'replyTo' };
    opts.replyTo = rt;
  }
  const propKey = eventKey ? 'DRAFT_ID_' + eventKey : '';
  const savedId = propKey ? (props.getProperty(propKey) || '') : '';
  let draft = null, updated = false;
  if (savedId) {
    try {
      const existing = GmailApp.getDraft(savedId);
      // keep: a draft someone may have started writing in is opened again as it is, never overwritten.
      if (existing && b.keep === true) return { ok: true, draftId: savedId, threadId: draftThreadId_(existing), updated: false, eventKey: eventKey };
      if (existing) {
        draft = existing.update(to, subject, text, opts) || existing;
        updated = true;
      }
    } catch (e) { /* draft was deleted or inaccessible; create a new one */ }
  }
  if (!draft) draft = GmailApp.createDraft(to, subject, text, opts);
  const draftId = draft.getId();
  if (propKey && draftId) props.setProperty(propKey, draftId);
  return { ok: true, draftId: draftId, threadId: draftThreadId_(draft), updated: updated, eventKey: eventKey || '' };
}
// Gmail's web address for a draft uses its thread id.
function draftThreadId_(draft) {
  try { return String(draft.getMessage().getThread().getId() || ''); } catch (e) { return ''; }
}

// This account's default Gmail signature (HTML), or '' when there is none or it cannot be read.
function draftSignature_() {
  if (typeof Gmail === 'undefined' || !Gmail.Users || !Gmail.Users.Settings) return '';
  try {
    const list = Gmail.Users.Settings.SendAs.list('me').sendAs || [];
    const me = list.filter(function (a) { return a.isDefault; })[0] || list.filter(function (a) { return a.isPrimary; })[0] || list[0];
    return me && me.signature ? String(me.signature) : '';
  } catch (e) { return ''; }
}
function draftPlain_(html) {
  return String(html).replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p|li|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n').trim();
}
function draftHtml_(text) {
  return String(text).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }).replace(/\r?\n/g, '<br>');
}

// ---- Send op (authenticated: DRAFT_API_KEY only) ---------------------------------------------------
// Sends one message from this account for the apwann.org Worker: luncheon reminders, PDH links, speaker and sponsor
// messages. Not for the full list: a regular Gmail account may email about 100 recipients a day from Apps Script, and
// the listserv confirmations share that. The day's message ids are kept so a retried request is not sent twice.
const FILE_TYPES = {
  pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', csv: 'text/csv', txt: 'text/plain', ics: 'text/calendar',
};
// The type of an attachment from its name, or '' when the name or type is not allowed.
function fileType_(name) {
  const m = /^[A-Za-z0-9 ._&()-]{1,115}\.([a-z]{3,4})$/.exec(name);
  return m && Object.prototype.hasOwnProperty.call(FILE_TYPES, m[1]) ? FILE_TYPES[m[1]] : '';
}
const SEND_DAILY_MAX = 50, SEND_MAX_RECIPIENTS = 5;
function sendEmail_(b) {
  const id = String(b.id || '');
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) return { ok: false, error: 'id' };
  const subject = String(b.subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 250);
  if (!subject) return { ok: false, error: 'subject' };
  const list = function (x) { return String(x == null ? '' : x).split(',').filter(function (s) { return s.trim(); }).map(lsEmail_); };
  const to = list(b.to), cc = list(b.cc), replyTo = list(b.replyTo);
  if (!to.length || to.concat(cc).some(function (x) { return !x; })) return { ok: false, error: 'to' };
  if (replyTo.length > 1 || replyTo.some(function (x) { return !x; })) return { ok: false, error: 'replyTo' };
  const n = to.length + cc.length;
  if (n > SEND_MAX_RECIPIENTS) return { ok: false, error: 'recipients' };

  const p = PropertiesService.getScriptProperties();
  const k = 'SITE_SENT_' + Utilities.formatDate(new Date(), 'America/Los_Angeles', 'yyyy-MM-dd');
  const sent = (p.getProperty(k) || '').split(',').filter(String);
  if (sent.indexOf(id) >= 0) return { ok: true, id: id, repeat: true };
  if (sent.length >= SEND_DAILY_MAX || MailApp.getRemainingDailyQuota() < n) return { ok: false, error: 'busy' };

  const m = { to: to.join(','), name: LS_FROM, subject: subject, body: String(b.body || '') };
  if (b.attachments != null) {   // a sponsor's invoice, or the files and calendar event of a test from the Email tab
    if (!Array.isArray(b.attachments) || b.attachments.length > 11) return { ok: false, error: 'attachments' };
    m.attachments = [];
    for (let i = 0; i < b.attachments.length; i++) {
      const a = b.attachments[i] || {}, name = String(a.filename || ''), data = String(a.data || ''), type = fileType_(name);
      if (!type) return { ok: false, error: 'attachment-filename' };
      if (!data || data.length > 14000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return { ok: false, error: 'attachment-data' };
      m.attachments.push(Utilities.newBlob(Utilities.base64Decode(data), type, name));
    }
  }
  if (cc.length) m.cc = cc.join(',');
  if (replyTo.length) m.replyTo = replyTo[0];
  if (b.htmlBody) m.htmlBody = String(b.htmlBody);
  if (b.inline != null) {   // pictures shown inside the message
    const pics = inlineImages_(b.inline);
    if (!pics) return { ok: false, error: 'inline' };
    m.inlineImages = pics;
  }
  MailApp.sendEmail(m);
  if (!sent.length) p.getKeys().forEach(function (old) { if (old.indexOf('SITE_SENT_') === 0 && old !== k) p.deleteProperty(old); });
  p.setProperty(k, sent.concat(id).join(','));
  return { ok: true, id: id };
}

// ---- Newsletter and announcement drafts (authenticated: DRAFT_API_KEY only) ------------------------
// { cid: blob } for the pictures of one message, or null when anything about them is wrong.
function inlineImages_(list) {
  if (!Array.isArray(list) || list.length > 12) return null;
  const out = {};
  let size = 0;
  for (let i = 0; i < list.length; i++) {
    const x = list[i] || {}, cid = String(x.cid || ''), data = String(x.data || '');
    size += data.length;
    if (!/^[a-z0-9]{1,20}$/.test(cid) || !/^image\/(png|jpeg|gif)$/.test(String(x.type)) || size > 4000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
    out[cid] = Utilities.newBlob(Utilities.base64Decode(data), x.type, cid);
  }
  return out;
}

// Saves one draft with a whole list in Bcc (or on To, which the Worker allows only for the board). Never sends. GmailApp allows only 50 recipients on a message, so this uses
// the Gmail API (allowed by the Gmail permission this script already has). The last request's id is kept, so a retried request does not leave a second draft.
const BULK_DRAFT_MAX = 2000;
function bulkDraft_(b) {
  const id = String(b.id || '');
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) return { ok: false, error: 'id' };
  const props = PropertiesService.getScriptProperties();
  let last = {};
  try { last = JSON.parse(props.getProperty('BULK_DRAFT_LAST') || '{}'); } catch (e) { /* start over */ }
  if (last.id === id) return { ok: true, draftId: last.draftId, threadId: last.threadId, count: last.count, repeat: true };

  const subject = String(b.subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 250);
  if (!subject) return { ok: false, error: 'subject' };
  const to = lsEmail_(b.to);
  if (!to) return { ok: false, error: 'to' };
  const seen = {};
  const bcc = (Array.isArray(b.bcc) ? b.bcc : []).map(lsEmail_).filter(function (x) { return x && !seen[x] && (seen[x] = true); });
  if (!bcc.length || bcc.length > BULK_DRAFT_MAX) return { ok: false, error: 'bcc' };
  const pics = inlineImages_(b.inline || []);
  if (!pics) return { ok: false, error: 'inline' };

  const files = Array.isArray(b.attachments) ? b.attachments : [];   // at most ten files and the calendar event
  let size = 0;
  if (files.length > 11 || files.some(function (f) {
    const data = String(f && f.data || '');
    size += data.length;
    return !fileType_(String(f && f.filename || '')) || (f.method && !/^(PUBLISH|REQUEST)$/.test(f.method)) || size > 16000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data);
  })) return { ok: false, error: 'attachment' };

  const lines = b.line === 'to' ? ['To: ' + bcc.join(',\r\n ')] : ['To: ' + to, 'Bcc: ' + bcc.join(',\r\n ')];
  const raw = bulkMime_(lines, subject, String(b.body || ''), String(b.htmlBody || ''), pics, files);
  // The upload address: the plain one refuses larger attachments.
  const res = UrlFetchApp.fetch('https://gmail.googleapis.com/upload/gmail/v1/users/me/drafts?uploadType=media', {
    method: 'post', contentType: 'message/rfc822', payload: raw, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) {
    Logger.log('bulk-draft: Gmail answered ' + res.getResponseCode() + ' ' + String(res.getContentText()).slice(0, 500));
    return { ok: false, error: res.getResponseCode() === 413 ? 'Gmail says the message is too large' : 'Gmail answered ' + res.getResponseCode() };
  }
  const d = JSON.parse(res.getContentText());
  const done = { id: id, draftId: String(d.id || ''), threadId: String(d.message && d.message.threadId || ''), count: bcc.length };
  props.setProperty('BULK_DRAFT_LAST', JSON.stringify(done));
  return { ok: true, draftId: done.draftId, threadId: done.threadId, count: done.count };
}

// The draft as a MIME message. No From line: Gmail fills in this account. Recipients are folded one address per line.
function bulkMime_(lines, subject, text, html, pics, files) {
  const b64 = function (s) { return Utilities.base64Encode(s, Utilities.Charset.UTF_8); };
  const wrap = function (s) { return s.replace(/.{1,76}/g, '$&\r\n'); };
  let subj = subject;
  if (/[^\x20-\x7e]/.test(subject)) {   // encoded in short pieces: one encoded word may be 75 characters
    const chars = Array.from(subject), words = [];
    for (let i = 0; i < chars.length; i += 10) words.push('=?UTF-8?B?' + b64(chars.slice(i, i + 10).join('')) + '?=');
    subj = words.join('\r\n ');
  }
  const bd = 'nn-' + Utilities.getUuid().replace(/-/g, ''), rel = bd + '-rel', cids = Object.keys(pics);
  const head = lines.concat(['Subject: ' + subj, 'MIME-Version: 1.0']);
  let body = ['Content-Type: multipart/alternative; boundary="' + bd + '"', '',
    '--' + bd, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(text)),
    '--' + bd, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(html)),
    '--' + bd + '--', ''];
  if (cids.length) body = ['Content-Type: multipart/related; boundary="' + rel + '"', '', '--' + rel].concat(body);
  cids.forEach(function (cid) {
    body = body.concat(['--' + rel, 'Content-Type: ' + pics[cid].getContentType(), 'Content-Transfer-Encoding: base64', 'Content-ID: <' + cid + '>',
      'Content-Disposition: inline', '', wrap(Utilities.base64Encode(pics[cid].getBytes()))]);
  });
  if (cids.length) body = body.concat(['--' + rel + '--', '']);
  if (files.length) {
    const mix = bd + '-mix';
    body = ['Content-Type: multipart/mixed; boundary="' + mix + '"', '', '--' + mix].concat(body);
    files.forEach(function (f) {
      body = body.concat(['--' + mix,
        // Gmail's compose window hides text/calendar files. The invitation's method is also written inside the file.
        'Content-Type: ' + fileType_(f.filename).replace('text/calendar', 'application/ics') + '; name="' + f.filename + '"',
        'Content-Transfer-Encoding: base64', 'Content-Disposition: attachment; filename="' + f.filename + '"', '', wrap(String(f.data))]);
    });
    body = body.concat(['--' + mix + '--', '']);
  }
  return head.concat(body).join('\r\n');
}

// What the board's Email tab adds to a message: this account's Gmail signature and the pictures in the "Newsletter Images"
// folder (its link is on the Newsletter tab of the APWA Members Sheet).
const KIT_BIG = 200 * 1024;
// Drive's small copy of a picture, or null. getThumbnail() has none for some files, so its web address is tried too.
function smallPicture_(f) {
  const ok = function (b) { return b && /^image\/(png|jpeg|gif)$/.test(b.getContentType()) && b.getBytes().length <= KIT_BIG; };
  try { const t = f.getThumbnail(); if (ok(t)) return t; } catch (e) { /* none */ }
  try {
    const r = UrlFetchApp.fetch('https://drive.google.com/thumbnail?sz=w360&id=' + encodeURIComponent(f.getId()), { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
    if (r.getResponseCode() === 200 && ok(r.getBlob())) return r.getBlob();
  } catch (e) { /* none */ }
  return null;
}
function newsletterKit_(b) {
  const out = { ok: true, signature: draftSignature_(), headshot: null, penned: null, logos: {}, skipped: [] };
  const names = (Array.isArray(b.logos) ? b.logos : []).slice(0, 10).map(String);
  if (!b.pictures) return out;
  const key = function (s) { return String(s).toLowerCase().replace(/\.(png|jpe?g|gif)$/, '').replace(/[^a-z0-9]/g, ''); };
  const files = function (folder) {
    const m = {}, it = folder.getFiles();
    while (it.hasNext()) { 
      const f = it.next();
      if (!/\.(png|jpe?g|gif)$/i.test(f.getName())) continue;
      const k = key(f.getName());
      if (!m[k] || f.getSize() < m[k].getSize()) m[k] = f;   // two with one name: the smaller, meant for email
    }
    return m;
  };
  const pic = function (f) {
    if (!f) return null;
    let blob = f.getBlob();
    if (blob.getBytes().length > KIT_BIG) blob = smallPicture_(f);   // this goes to the whole list
    if (!blob || blob.getBytes().length > KIT_BIG) { out.skipped.push(f.getName()); return null; }
    return { type: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) };
  };
  try {
    const sh = lsBook_().getSheetByName('Newsletter');
    const row = (sh ? sh.getDataRange().getValues() : []).filter(function (r) { return String(r[0]).trim() === 'Images folder'; })[0];
    const id = (/[-\w]{25,}/.exec(String(row && row[1] || '')) || [])[0];
    if (!id) return out;
    const folder = DriveApp.getFolderById(id), top = files(folder);
    out.headshot = pic(top.headshot);
    out.penned = pic(top.signature);
    const sub = names.length ? folder.getFoldersByName('Sponsor Logos') : null;
    if (sub && sub.hasNext()) {
      const logos = files(sub.next());
      names.forEach(function (n) { const p = pic(logos[key(n)]); if (p) out.logos[n] = p; });
    }
  } catch (e) { out.skipped.push('the Newsletter Images folder'); }
  return out;
}

// Saves a sponsor's invoice in its year's folder (made when missing) inside the given Drive folder.
// The same file name replaces the earlier copy: the invoice was sent again that day.
function fileInvoice_(b) {
  const name = String(b.filename || ''), data = String(b.data || ''), year = String(b.year || '');
  if (!/^[A-Za-z0-9 .&()-]{1,120}\.(pdf|docx)$/.test(name)) return { ok: false, error: 'filename' };
  if (!/^\d{4}-\d{2}$/.test(year)) return { ok: false, error: 'year' };
  if (!data || data.length > 14000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return { ok: false, error: 'data' };
  const type = /\.pdf$/.test(name) ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  return fileIn_(b.folderId, 'Invoices ' + year, name, type, data);
}
// Keeps a sponsor's logo in the Sponsor Logos folder, next to the invoices. The name has the upload date, so older logos stay.
function fileLogo_(b) {
  const name = String(b.filename || ''), data = String(b.data || '');
  const ext = (/^[A-Za-z0-9 .&()-]{1,120}\.(png|jpe?g|webp|svg)$/.exec(name) || [])[1];
  if (!ext) return { ok: false, error: 'filename' };
  if (!data || data.length > 14000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return { ok: false, error: 'data' };
  return fileIn_(b.folderId, 'Sponsor Logos', name, { png: 'image/png', webp: 'image/webp', svg: 'image/svg+xml' }[ext] || 'image/jpeg', data);
}
// Saves a file in a folder (made when missing) inside the given one; the same file name replaces the earlier copy.
function fileIn_(homeId, title, name, type, data) {
  return { ok: true, id: keepIn_(folderIn_(homeId, title), Utilities.newBlob(Utilities.base64Decode(data), type, name)).getId() };
}
function folderIn_(homeId, title) {
  const home = DriveApp.getFolderById(String(homeId || '')), found = home.getFoldersByName(title);
  return found.hasNext() ? found.next() : home.createFolder(title);
}
function keepIn_(folder, blob) {
  const old = folder.getFilesByName(blob.getName()), file = folder.createFile(blob);
  while (old.hasNext()) { const f = old.next(); if (f.getId() !== file.getId()) f.setTrashed(true); }
  return file;
}
// Keeps a copy of an email from the board's Email tab: a PDF to read, and a web page to copy the text from. A saved message's
// page also holds the board's own data for it, unseen, so it can be put back exactly.
const EMAILS_FOLDER_ID = '1m2eMfJHQjyJBQx6YKkne-P1EaEltNLp9';   // found by ID, so the folder can be renamed or moved
function fileEmail_(b) {
  const name = String(b.name || ''), html = String(b.html || ''), data = String(b.data || '').replace(/</g, '\\u003c');
  const title = b.kind === 'newsletter' ? 'Newsletters' : b.kind === 'template' ? 'Ad-Hoc Templates' : b.kind === 'announcement' ? 'Ad-Hoc Announcements' : '';
  const ym = /^(20\d\d)-(0[1-9]|1[0-2])$/.exec(String(b.month || ''));
  if (!title) return { ok: false, error: 'kind' };
  if (!ym && b.kind !== 'template') return { ok: false, error: 'month' };
  if (!/^[^\/\\\x00-\x1f]{1,120}$/.test(name)) return { ok: false, error: 'filename' };
  if (!html || html.length + data.length > 14000000) return { ok: false, error: 'data' };
  let folder = folderIn_(propSheetId_('EMAILS_FOLDER_ID', EMAILS_FOLDER_ID), title);
  if (b.kind !== 'template') {   // Newsletters > 2027 > 01 January
    const month = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][ym[2] - 1];
    folder = folderIn_(folderIn_(folder.getId(), ym[1]).getId(), ym[2] + ' ' + month);
  }
  keepIn_(folder, Utilities.newBlob(html + (data ? '\n<script type="application/json" id="board-message">' + data + '</script>' : ''), 'text/html', name + '.html'));
  let pdf = true;
  try { keepIn_(folder, Utilities.newBlob(html, 'text/html', name + '.html').getAs('application/pdf').setName(name + '.pdf')); }
  catch (e) { pdf = false; console.warn('No PDF of ' + name + ': ' + (e && e.message || e)); }   // the page is kept either way
  return { ok: true, pdf: pdf };
}

// The saved messages in Drive, for Import on the Email tab: a list, or with b.id the board's own data of that one. Only files
// in these folders can be read. Copies of drafts (their name starts with a date) hold no board data and are left out.
function emailCopies_(b) {
  const files = [];
  (function look(folder, path) {
    const all = folder.getFiles(), subs = folder.getFolders();
    while (all.hasNext()) {
      const f = all.next(), name = f.getName();
      if (path && /\.html$/.test(name) && !/^\d{4}-\d{2}-\d{2} /.test(name) && !f.isTrashed()) files.push({ file: f, name: name.slice(0, -5), folder: path });
    }
    while (subs.hasNext()) {
      const s = subs.next(), title = s.getName();
      if (!s.isTrashed() && (path || title === 'Newsletters' || title === 'Ad-Hoc Templates')) look(s, path ? path + ' > ' + title : title);
    }
  })(DriveApp.getFolderById(propSheetId_('EMAILS_FOLDER_ID', EMAILS_FOLDER_ID)), '');
  if (!b.id) return { ok: true, files: files.map(function (x) { return { id: x.file.getId(), name: x.name, folder: x.folder }; }) };
  const hit = files.filter(function (x) { return x.file.getId() === b.id; })[0];
  if (!hit) return { ok: false, error: 'the file is not in the folder any more' };
  const kept = /<script type="application\/json" id="board-message">([\s\S]*?)<\/script>\s*$/.exec(hit.file.getBlob().getDataAsString('UTF-8'));
  return kept ? { ok: true, data: kept[1] } : { ok: false, error: 'the file holds no saved message' };
}

// Keeps the website's own data in the chapter's Website Backup folder (private), found by its ID, so it can be renamed or moved.
// If it is deleted, a new one is made in My Drive. The newest eight weekly files stay; older ones go to the trash. Headshots stay.
const BACKUP_FOLDER_ID = '1mBEAKn7WHuWHP9Ke8PU4ZvetoyNVbf8L';
const BACKUPS_KEPT = 8;
function backupFolder_() {
  try { const f = DriveApp.getFolderById(propSheetId_('BACKUP_FOLDER_ID', BACKUP_FOLDER_ID)); if (!f.isTrashed()) return f; }
  catch (e) { console.warn('The backup folder is gone, making a new one: ' + (e && e.message || e)); }
  const made = DriveApp.createFolder('Website Backup');
  PropertiesService.getScriptProperties().setProperty('BACKUP_FOLDER_ID', made.getId());
  return made;
}
function fileBackup_(b) {
  const name = String(b.name || ''), data = String(b.data || ''), week = /^Website backup \d{4}-\d{2}-\d{2}\.json$/;
  if (!data || data.length > 14000000) return { ok: false, error: 'data' };
  if (b.kind === 'headshot') {
    const ext = (/^[A-Za-z0-9-]{1,60}\.(png|jpg)$/.exec(name) || [])[1];
    if (!ext) return { ok: false, error: 'filename' };
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return { ok: false, error: 'data' };
    return fileIn_(backupFolder_().getId(), 'Speaker Headshots', name, ext === 'png' ? 'image/png' : 'image/jpeg', data);
  }
  if (b.kind !== 'week') return { ok: false, error: 'kind' };
  if (!week.test(name)) return { ok: false, error: 'filename' };
  const folder = backupFolder_();
  keepIn_(folder, Utilities.newBlob(data, 'application/json', name));
  const all = folder.getFiles(), weeks = [];
  while (all.hasNext()) { const f = all.next(); if (!f.isTrashed() && week.test(f.getName())) weeks.push(f); }
  weeks.sort(function (x, y) { return x.getName() < y.getName() ? 1 : -1; }).slice(BACKUPS_KEPT).forEach(function (f) { f.setTrashed(true); });
  return { ok: true };
}

// Run this once from the editor (select setup, click Run) to create the tabs and grant access.
function setup() {
  // Also tidies older rows: anyone not checked in gets By and At cleared.
  const ck = sheet_(SHEET_CHECKINS, CK_HEAD), v = ck.getDataRange().getValues();
  for (let i = 1; i < v.length; i++) if (v[i][4] !== true && (v[i][5] || v[i][6])) {
    ck.getRange(i + 1, 6, 1, 3).setValues([['', '', v[i][7] || v[i][6] || '']]);
  }
  const ro = SpreadsheetApp.openById(propSheetId_('CHECKIN_SHEET_ID', SHEET_ID)).getSheetByName(SHEET_ROSTER);
  if (ro) {
    const w = ro.getDataRange().getValues();
    if (w.length && w[0][0] === 'Reg #') for (let i = 1; i < w.length; i++) if (w[i][12] !== 'Yes' && (w[i][13] || w[i][14])) ro.getRange(i + 1, 14, 1, 2).setValues([['', '']]);
  }
  sheet_(SHEET_ROSTER, RO_HEAD);
  // Listserv: checks this account can open the APWA Members Sheet, and adds its Sign-ups tab.
  try { lsMembers_(); lsSignups_(); Logger.log('Listserv: the APWA Members Sheet is reachable.'); }
  catch (e) { Logger.log('Listserv: cannot use the APWA Members Sheet (' + (e && e.message || e) + '). Share it with this Google account as an editor.'); }
  // Sponsors: its own Sheet, shared with the sponsor contact.
  try { spSheet_(); Logger.log('Sponsors: the Sponsors List Sheet is ready: ' + spUrl_()); }
  catch (e) { Logger.log('Sponsors: cannot use the Sponsors List Sheet (' + (e && e.message || e) + '). Check SPONSORS_SHEET_ID and share the Sheet with this Google account as an editor.'); }
  fbSheet_();
  MailApp.getRemainingDailyQuota();   // asks for the send-email permission now
  DriveApp.getRootFolder();           // asks for the Drive permission (sponsor invoices)
  if (typeof GmailApp !== 'undefined' && GmailApp.getAliases) GmailApp.getAliases();   // asks for the Gmail draft permission at install time
  if (typeof certSettings_ === 'function') {   // certificates.gs, for the board's Certificates tab: asks for the Google Docs permission
    try {
      const id = certIdOf_(certSettings_()['Template document']);
      if (id) DocumentApp.openById(id);
      Logger.log(id ? 'Certificates: ready for the board page.' : 'Certificates: not set up yet. In the Luncheon Registration Sheet, choose APWA PDH > Set up certificates.');
    } catch (e) { Logger.log('Certificates: cannot open the certificate template (' + (e && e.message || e) + ').'); }
  }
  const p = PropertiesService.getScriptProperties().getProperty('ATTENDEES_PASSPHRASE');
  Logger.log(p ? 'Ready. The passphrase is set.' : 'Tabs created. Now add the ATTENDEES_PASSPHRASE script property.');
}
