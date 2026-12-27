// APWA Northern Branch - PDH certificates of attendance, for people checked in on this Sheet.
//
// Install (once): this goes in the "PDH Certificate" project at script.google.com (My Projects), which is attached to the
// Luncheon Registration Sheet (Extensions > Apps Script opens the same project). The menu does not work from the standalone "APWA Check-In" project (which
// holds checkin.gs): only a script attached to the Sheet can add a menu. Replace Code.gs with this whole file, save,
// then reload the Sheet. An "APWA PDH" menu appears.
// First use: APWA PDH > Set up certificates (Google asks once for access to Drive, Docs and Gmail drafts).
//
// After a luncheon: APWA PDH > Prepare certificates for an event... lists events with people checked in
// (Check-ins tab, Checked in = TRUE), shows the topic, speaker, date and place from the event's Square Online
// description for you to check (PDH hours default from the PDH Settings tab), and fills the Certificates tab.
// Review the names and emails there, then APWA PDH > Make certificates + Gmail drafts. Make rechecks Square first
// and fills any blank topic or speaker (so a speaker added on the day still lands on the certificates).
// Nothing is ever sent: each certificate is saved as a Gmail draft in this Google account; open Drafts and press Send.
//
// This file is also in the "APWA Check-In" project (as Certificates.gs), where the board page's Certificates tab uses it.
// So no name here may also be in checkin.gs (a test checks); most start with cert / CERT_.

const CERT_SHEET_ID = '1qJgdiyGR8y0LRa0UboV7UNMiLTg_xjlleGPmR8AGEtY';   // the chapter's check-in Google Sheet
const CERT_TZ = 'America/Los_Angeles';
const CERT_LOGO = 'https://apwann.org/assets/logo.png';
const CERT_BORDER = 'https://apwann.org/assets/certificate-border.png';   // decoration only
const CERT_LINE_PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWOIymj6DwAEqAJEAXCNrgAAAABJRU5ErkJggg==';   // 1x1 PNG in the line color, stretched into the signature line
// Topic, speaker, date and place of each event, read from the Square Online descriptions by the cards build.
const CERT_DETAILS_URL = 'https://apwann.org/event-details.json';
const CERT_TAB = 'Certificates';
const CERT_SETTINGS_TAB = 'PDH Settings';
const CERT_PDH_INDEX_TAB = 'PDH Index';
const CERT_PDH_INDEX_HEAD = ['Cert ID', 'Email', 'Name', 'Event', 'Date', 'Topic', 'PDH', 'Drive File ID', 'Issued At'];
const CERT_PDH_C = {};
CERT_PDH_INDEX_HEAD.forEach(function (h, i) { CERT_PDH_C[h] = i; });
const CERT_SNAPSHOTS_TAB = 'Event Snapshots';
const CERT_SNAPSHOTS_HEAD = ['Event ID', 'Event', 'Date', 'Registered', 'Checked In', 'No Show', 'PDH Issued', 'Archived At'];
const CERT_SNAP_C = {};
CERT_SNAPSHOTS_HEAD.forEach(function (h, i) { CERT_SNAP_C[h] = i; });
const CERT_HEAD = ['Cert ID', 'Event ID', 'Event', 'Date', 'Name', 'Email', 'PDH', 'Topic', 'Speaker', 'Location', 'Attendee ID', 'Note', 'Status', 'PDF', 'Issued'];
const CERT_C = {};
CERT_HEAD.forEach(function (h, i) { CERT_C[h] = i; });
const CERT_DEFAULTS = [
  ['Provider', 'APWA Nevada Chapter, Northern Branch'],
  ['Signed by', 'Randall Rice, PE'],
  ['Signer title', 'Branch Chair'],
  ['Default location', 'Reno, Nevada'],
  ['Default PDH', 1],
  ['Reply-to email', ''],
  ['Email subject', 'Your PDH certificate: {{EVENT}}'],
  ['Email message', 'Hi {{FIRST}},\n\nThank you for attending the {{EVENT}} on {{DATE}}. Your certificate of attendance for {{PDH}} professional development hour(s) is attached. Please keep it with your continuing education records.\n\nCertificate number: {{CERT_ID}}\n\n{{SIGNER}}\n{{SIGNER_TITLE}}, {{PROVIDER}}'],
  ['Template document', ''],
  ['Certificates folder', ''],
  ['Feedback link in email', 'Yes'],
  ['Sponsor thank-you subject', 'Thank you for sponsoring the APWA Northern Branch luncheon'],
  ['Sponsor thank-you message', 'Hi {{CONTACT_FIRST}},\n\nOn behalf of the APWA Nevada Chapter, Northern Branch, thank you to {{COMPANY}} for sponsoring {{LUNCHEON}}. Sponsors like you keep our monthly luncheons affordable and help local public works professionals learn and connect.\n\nWe hope to see you at a luncheon soon.\n\n{{SIGNER}}\n{{SIGNER_TITLE}}, {{PROVIDER}}'],
];
const CERT_FEEDBACK_URL = 'https://apwann.org/feedback/';   // the luncheon feedback page
const CERT_TIME_LIMIT_MS = 270000;   // Apps Script stops a run at 6 minutes; leave room to save progress

// ---------- menu ----------

function onOpen() {
  SpreadsheetApp.getUi().createMenu('APWA PDH')   // top to bottom in the order they are run
    // Setup (first time, or when the chair or design changes)
    .addItem('Set up certificates', 'certSetup')
    .addItem('Preview a sample certificate', 'certSample')
    .addItem('Rebuild certificate template', 'certRebuildTemplate')
    .addSeparator()
    // After each luncheon: certificates
    .addItem('Prepare certificates for an event...', 'certShowPrepare')
    .addItem('Add presenter PDH row...', 'certAddPresenterRow')
    .addItem('Make certificates + Gmail drafts', 'certMakeWithDrafts')
    .addItem('Make certificates only (no email)', 'certMakePdfOnly')
    .addSeparator()
    // Then thank the sponsor
    .addItem('Draft sponsor thank-you emails', 'spThankDrafts')
    .addSeparator()
    // Last
    .addItem('Archive a past event...', 'certArchive')
    .addToUi();
}

// ---------- pure helpers (tested offline in build/tests) ----------

// PDH hours typed or in a cell: a number from 0 to 8, else NaN. 0 is allowed (a talk that did not qualify); blank is not 0.
function certHours_(x) {
  const n = x == null || String(x).trim() === '' ? NaN : Number(x);
  return n >= 0 && n <= 8 ? n : NaN;
}
const CERT_HOURS_MSG = 'PDH hours should be between 0 and 8.';

function certFmtPdh_(n) {
  if (n === '' || n == null) return '';
  const x = Math.round(Number(n) * 100) / 100;
  if (!isFinite(x)) return '';
  return Number.isInteger(Math.round(x * 100) / 10) ? x.toFixed(1) : x.toFixed(2);
}

// "Pat Ray, Sam Cho; Lu & Mo" -> names. Ignores N/A, none, numbers.
function certSplitNames_(s) {
  return String(s || '').split(/\s*(?:,|;|\n|&|\band\b|\+)\s*/i)
    .map(function (x) { return x.trim(); })
    .filter(function (x) { return /[a-z]/i.test(x) && !/^(n\/?a|none|no|na|tbd)$/i.test(x); });
}

const CERT_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;
function certIso_(d) {
  if (typeof d !== 'string') return null;
  const s = d.trim();
  if (!CERT_ISO_RE.test(s)) return null;
  const dt = new Date(s);
  return isNaN(dt.getTime()) ? null : dt;
}
function certIsDate_(d) {
  return (Object.prototype.toString.call(d) === '[object Date]' && !isNaN(d.getTime())) || !!certIso_(d);
}

function certEmailOk_(e) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(e || '').trim()); }

function certFill_(text, map) {
  return String(text || '').replace(/\{\{([A-Z_]+)\}\}/g, function (m, k) { return Object.prototype.hasOwnProperty.call(map, k) ? String(map[k]) : m; });
}

// A date typed as text ("2026-12-17") is that day at local noon, like certPrepare writes; new Date() would read UTC midnight (the day before here).
function certDate_(d) {
  if (Object.prototype.toString.call(d) === '[object Date]') return d;
  const s = String(d == null ? '' : d).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], 12);
  return s ? new Date(s) : new Date(NaN);
}
function certDay_(d, fmt) { return Utilities.formatDate(certDate_(d), CERT_TZ, fmt || 'yyyy-MM-dd'); }
// Text from Square (names, event, topic) written to the Sheet: a leading = + - @ would make it a formula.
function certText_(x) { return typeof x === 'string' && /^[=+\-@]/.test(x) ? "'" + x : x; }

// Certificate numbers: NN-YYYYMMDD-001, counting up per event date.
function certNextId_(date, ids) {
  const prefix = 'NN-' + certDay_(date, 'yyyyMMdd') + '-';
  let max = 0;
  ids.forEach(function (id) {
    id = String(id || '');
    if (id.indexOf(prefix) === 0) max = Math.max(max, parseInt(id.slice(prefix.length), 10) || 0);
  });
  return prefix + ('00' + (max + 1)).slice(-3);
}

// Events with at least one person checked in (Check-ins tab values), newest first.
// date = the day most check-ins happened (Pacific time).
function certEventsFromChecks_(ck) {
  const by = {};
  const order = [];
  for (let i = 1; i < ck.length; i++) {
    const r = ck[i];
    const id = String(r[0] || '');
    if (!id || r[4] !== true) continue;
    if (!by[id]) { by[id] = { id: id, name: String(r[1] || ''), count: 0, days: {} }; order.push(id); }
    const e = by[id];
    e.count++;
    if (r[1]) e.name = String(r[1]);
    if (certIsDate_(r[6])) { const d = certDay_(r[6]); e.days[d] = (e.days[d] || 0) + 1; }
  }
  return order.map(function (id) {
    const e = by[id];
    const day = Object.keys(e.days).sort(function (a, b) { return e.days[b] - e.days[a] || a.localeCompare(b); })[0] || '';
    return { id: e.id, name: e.name, count: e.count, date: day };
  }).sort(function (a, b) { return b.date.localeCompare(a.date); });
}

// One row per person checked in for the event (Check-ins tab, Checked in = TRUE), with the email from the
// Attendees tab. Additional attendees named on a registration get their own row, flagged to confirm.
function certBuildRows_(eventId, ck, ro) {
  const reg = {};
  if (ro.length && ro[0][0] === 'Reg #') {
    for (let i = 1; i < ro.length; i++) if (String(ro[i][16]) === String(eventId)) reg[String(ro[i][15])] = ro[i];
  }
  const out = [];
  for (let i = 1; i < ck.length; i++) {
    const c = ck[i];
    if (String(c[0]) !== String(eventId) || c[4] !== true) continue;
    const id = String(c[2] || '');
    const r = reg[id];
    const clean = function (s) { s = String(s || '').trim(); return s === '(no name)' || /^Guest \d+ of /.test(s) ? '' : s; };
    const guest = /\+\d+$/.test(id);   // an extra seat on someone else's purchase (build/seats.mjs)
    const name = (r && clean(r[3])) || clean(c[3]) || (!guest && r && clean(r[8])) || '';
    const email = r ? String(r[9] || '').trim() : '';
    let note = '';
    if (!r) note = 'Not on the Attendees tab: add the email';
    else if (!email) note = 'No email on the registration';
    else if (!certEmailOk_(email)) note = 'Email looks wrong';
    else if (guest) note = 'Seat bought by ' + (String(r[8] || '').trim() || 'someone else') + ': confirm their name and email';
    out.push({ attendeeId: id, name: name, email: email, note: note });
    if (r) certSplitNames_(r[4]).forEach(function (x, k) {
      out.push({ attendeeId: id + '+' + (k + 1), name: x, email: email, note: 'Additional attendee on ' + name + "'s registration: confirm they attended and their email" });
    });
  }
  return out;
}

// Placeholder values for the template and the email.
function certMap_(row, s) {
  const pdh = certFmtPdh_(row.pdh);
  return {
    NAME: row.name, FIRST: String(row.name || '').split(/\s+/)[0], EVENT: row.event, TOPIC: row.topic,
    SPEAKER: row.speaker || '', PRESENTED_BY: row.speaker ? 'Presented by ' + row.speaker : '',
    DATE: row.date ? certDay_(row.date, 'MMMM d, yyyy') : '', LOCATION: row.location || '', PDH: pdh,
    PROVIDER: s['Provider'] || '', SIGNER: s['Signed by'] || '', SIGNER_TITLE: s['Signer title'] || '',
    CERT_ID: row.id || '', ISSUED: certDay_(new Date(), 'MMMM d, yyyy'),
  };
}

function certRowProblem_(row) {
  if (!String(row.name || '').trim()) return 'no name';
  if (!certIsDate_(row.date)) return 'no event date';
  if (isNaN(certHours_(row.pdh))) return 'no PDH hours';
  if (!String(row.topic || '').trim()) return 'no topic';
  return '';
}

// ---------- Sheet helpers ----------

function certPropSheetId_(key, fallback) {
  return PropertiesService.getScriptProperties().getProperty(key) || fallback;
}
function certSs_() {
  return SpreadsheetApp.getActiveSpreadsheet() || SpreadsheetApp.openById(certPropSheetId_('CHECKIN_SHEET_ID', CERT_SHEET_ID));
}

function certTab_(name, head) {
  const ss = certSs_();
  let sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); sh.appendRow(head); sh.setFrozenRows(1); sh.getRange(1, 1, 1, head.length).setFontWeight('bold'); }
  else certHealHeader_(sh, head);
  return sh;
}

// Puts the header row back if it was deleted or cleared: a cleared row 1 is refilled, and when row 1 holds
// data (the header row was deleted) a new row is inserted above it, so no data is lost or overwritten.
function certHealHeader_(sh, head) {
  const first = sh.getRange(1, 1, 1, head.length).getValues()[0];
  if (String(first[0]).trim() === head[0]) {
    if (first.some(function (v, i) { return String(v).trim() !== head[i]; })) sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    return false;
  }
  if (first.some(function (v) { return v !== '' && v != null; })) sh.insertRowBefore(1);
  sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
  sh.setFrozenRows(1);
  return true;
}

function certValues_(name) { const sh = certSs_().getSheetByName(name); return sh ? sh.getDataRange().getValues() : [['']]; }

function certSettings_() {
  const sh = certTab_(CERT_SETTINGS_TAB, ['Setting', 'Value']);
  const v = sh.getDataRange().getValues();
  const have = {};
  for (let i = 1; i < v.length; i++) if (v[i][0]) have[String(v[i][0]).trim()] = v[i][1];
  CERT_DEFAULTS.forEach(function (d) { if (!(d[0] in have)) { sh.appendRow(d); have[d[0]] = d[1]; } });
  return have;
}

function certSetSetting_(key, value) {
  const sh = certTab_(CERT_SETTINGS_TAB, ['Setting', 'Value']);
  const v = sh.getDataRange().getValues();
  for (let i = 1; i < v.length; i++) if (String(v[i][0]).trim() === key) { sh.getRange(i + 1, 2).setValue(value); return; }
  sh.appendRow([key, value]);
}

function certIdOf_(s) { const m = /[-\w]{25,}/.exec(String(s || '')); return m ? m[0] : ''; }

function certRowObj_(r) {
  return {
    id: String(r[CERT_C['Cert ID']] || '').trim(), eventId: String(r[CERT_C['Event ID']] || ''), event: String(r[CERT_C['Event']] || ''),
    date: r[CERT_C['Date']] ? certDate_(r[CERT_C['Date']]) : null,
    name: String(r[CERT_C['Name']] || '').trim(), email: String(r[CERT_C['Email']] || '').trim(), pdh: r[CERT_C['PDH']],
    topic: String(r[CERT_C['Topic']] || '').trim(), speaker: String(r[CERT_C['Speaker']] || '').trim(), location: String(r[CERT_C['Location']] || '').trim(),
    status: String(r[CERT_C['Status']] || '').trim(),
  };
}

// ---------- Set up ----------

function certSetup() {
  const ui = SpreadsheetApp.getUi();
  const s = certSettings_();
  certTab_(CERT_TAB, CERT_HEAD);
  let folder = null;
  try { folder = DriveApp.getFolderById(certIdOf_(s['Certificates folder'])); } catch (e) { folder = null; }
  if (!folder) { folder = certHome_().createFolder('APWA PDH Certificates'); certSetSetting_('Certificates folder', folder.getUrl()); }
  let tpl = null;
  try { tpl = DriveApp.getFileById(certIdOf_(s['Template document'])); } catch (e) { tpl = null; }
  if (!tpl) {
    tpl = DriveApp.getFileById(certMakeTemplate_(folder));
    tpl.moveTo(folder);
    certSetSetting_('Template document', 'https://docs.google.com/document/d/' + tpl.getId() + '/edit');
  }
  ui.alert('PDH certificates are set up',
    'Certificates go in the Drive folder "' + folder.getName() + '".\n\n' +
    'The certificate design is a Google Doc (link on the PDH Settings tab). Change fonts, add a signature image, ' +
    'or move things around there; keep the {{...}} placeholders. Check the signer and email text on the PDH Settings tab too.\n\n' +
    'Try APWA PDH > Preview a sample certificate.', ui.ButtonSet.OK);
}

// Points to pixels, for image sizes (Docs images are sized in pixels at 96 per inch; text in points at 72).
function certPx_(pt) { return Math.max(1, Math.round(pt * 4 / 3)); }

// Where a new certificates folder goes: next to this Sheet (the Square Check-In List folder), else My Drive.
// The folder is found by the link on the PDH Settings tab afterwards, so it can be moved freely.
function certHome_() {
  try {
    const parents = DriveApp.getFileById(certSs_().getId()).getParents();
    if (parents.hasNext()) return parents.next();
  } catch (e) { /* no access to the Sheet's folder */ }
  return DriveApp.getRootFolder();
}

// A landscape letter Google Doc with placeholders, inside a decorative border (checked with a two-line topic).
// The chair can restyle it freely. A signature image named signature.png (or .jpg) in the certificates folder
// goes above the signature line; it stays in the chapter's Drive and is never published.
const CERT_SIGNATURE_FILES = ['signature.png', 'signature.jpg', 'signature.jpeg'];

function certSignature_(folder) {
  for (let i = 0; i < CERT_SIGNATURE_FILES.length; i++) {
    const it = folder.getFilesByName(CERT_SIGNATURE_FILES[i]);
    if (it.hasNext()) return it.next().getBlob();
  }
  return null;
}

function certMakeTemplate_(folder) {
  const doc = DocumentApp.create('APWA PDH certificate template');
  const body = doc.getBody();
  // Letter landscape. The decorative border (744 x 564 pt) fills the page inside the 24 pt margins; the text is
  // indented 46 pt inside it and starts 58 pt down, which centers a one-line topic (a two-line topic still fits).
  body.setPageWidth(792).setPageHeight(612).setMarginTop(24).setMarginBottom(24).setMarginLeft(24).setMarginRight(24);
  const C = DocumentApp.HorizontalAlignment.CENTER;
  const tiny = {};
  tiny[DocumentApp.Attribute.FONT_SIZE] = 1;
  const fetchBlob = function (url) {
    try { const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true }); return r.getResponseCode() === 200 ? r.getBlob() : null; } catch (e) { return null; }
  };
  // Image sizes in Apps Script are pixels (1 pt = 4/3 px); everything else here is points. h is in points.
  const image = function (p, blob, h) {
    const img = p.appendInlineImage(blob);
    const px = certPx_(h);
    img.setWidth(Math.round(img.getWidth() * px / img.getHeight())).setHeight(px);
    return img;
  };
  const para = function (text, after) {
    return body.appendParagraph(text).setAlignment(C).setSpacingBefore(0).setSpacingAfter(after || 0).setLineSpacing(1).setIndentStart(46).setIndentEnd(46).setIndentFirstLine(46);
  };
  // Anchor paragraph at the top-left of the margins, holding the border behind the text.
  const anchor = body.getParagraphs()[0];
  anchor.setSpacingBefore(0).setSpacingAfter(0).setLineSpacing(1).setAttributes(tiny);
  // Apps Script cannot put an image behind text; the border is transparent inside, so in front of text looks the same.
  // (In the template Doc, click near the text rather than on the frame to edit it.)
  const border = fetchBlob(CERT_BORDER);
  if (border) {
    try {
      anchor.addPositionedImage(border).setLayout(DocumentApp.PositionedLayout.ABOVE_TEXT).setLeftOffset(0).setTopOffset(0).setWidth(certPx_(744)).setHeight(certPx_(564));
    } catch (e) { console.warn('certificate border skipped: ' + (e && e.message || e)); }
  }
  const logoP = para('', 4).setSpacingBefore(58);
  const logo = fetchBlob(CERT_LOGO);
  if (logo) image(logoP, logo, 60);
  const navy = '#1B3A6B', gray = '#5A6882', orange = '#D9481F', teal = '#0E8FB0';
  const add = function (text, size, color, bold, after) {
    const p = para(text, after);
    p.editAsText().setFontFamily('Arial').setFontSize(size).setForegroundColor(color).setBold(!!bold);
    return p;
  };
  add('CERTIFICATE OF ATTENDANCE', 15, orange, true, 3);
  add('Professional Development Hours', 30, navy, true, 8);
  add('This certifies that', 14, gray, false, 4);
  add('{{NAME}}', 38, navy, true, 6);
  add('attended the presentation', 14, gray, false, 4);
  add('{{TOPIC}}', 21, navy, true, 3);
  add('{{PRESENTED_BY}}', 14, gray, false, 8);
  add('{{EVENT}}', 13, gray, false, 1);
  add('{{DATE}}  ·  {{LOCATION}}', 13, gray, false, 9);
  add('Professional development hours earned: {{PDH}}', 19, teal, true, 6);
  // Signature sitting right on a solid line. The paragraphs use a 1 pt font so no text gap opens between them.
  const sig = folder ? certSignature_(folder) : null;
  const sigP = para('', 0);
  if (sig) image(sigP, sig, 58);
  else sigP.setSpacingBefore(40);   // room to sign by hand
  sigP.setAttributes(tiny);
  const lineP = para('', 3);
  lineP.appendInlineImage(Utilities.newBlob(Utilities.base64Decode(CERT_LINE_PIXEL), 'image/png', 'line.png')).setWidth(certPx_(280)).setHeight(certPx_(1.4));
  lineP.setAttributes(tiny);
  add('{{SIGNER}}, {{SIGNER_TITLE}}', 14, navy, true, 0);
  add('{{PROVIDER}}', 12, gray, false, 8);
  add('Certificate {{CERT_ID}}  ·  Issued {{ISSUED}}', 8.5, '#9AA6BA', false, 0);
  doc.saveAndClose();
  return doc.getId();
}

// Menu: makes a new template with the current design (and signature.png, if it is in the folder).
// The old template is kept, renamed "(old ...)", in case it had hand edits.
function certRebuildTemplate() {
  const ui = SpreadsheetApp.getUi();
  const s = certSettings_();
  let folder = null;
  try { folder = DriveApp.getFolderById(certIdOf_(s['Certificates folder'])); } catch (e) { folder = null; }
  if (!folder) { ui.alert('Run APWA PDH > Set up certificates first.'); return; }
  const sig = certSignature_(folder);
  const go = ui.alert('Rebuild the certificate template?',
    'Makes a new template with the current design' + (sig ? ' and the signature image in the certificates folder' : '. No signature.png was found in the certificates folder, so the signature line is left blank to sign by hand') +
    '.\n\nThe current template is kept, renamed "(old)". Certificates already made do not change.', ui.ButtonSet.YES_NO);
  if (go !== ui.Button.YES) return;
  const tpl = DriveApp.getFileById(certMakeTemplate_(folder));   // built first, so a failure leaves the old one as it was
  try { const old = DriveApp.getFileById(certIdOf_(s['Template document'])); old.setName(old.getName() + ' (old ' + certDay_(new Date()) + ')'); } catch (e) { /* no old template */ }
  tpl.moveTo(folder);
  certSetSetting_('Template document', 'https://docs.google.com/document/d/' + tpl.getId() + '/edit');
  ui.alert('New template ready', 'Try APWA PDH > Preview a sample certificate.', ui.ButtonSet.OK);
}

// ---------- Prepare ----------

function certShowPrepare() {
  const ui = SpreadsheetApp.getUi();
  const s = certSettings_();
  const events = certEventsFromChecks_(certValues_('Check-ins'));
  if (!events.length) { ui.alert('No one is checked in yet', 'Certificates are made for people ticked as checked in on the Check-ins tab. None were found.', ui.ButtonSet.OK); return; }
  certTab_(CERT_TAB, CERT_HEAD);   // repairs the header row if it went missing
  // Prefill from the event's Square Online description, then from rows already prepared (those win).
  const details = certDetails_();
  events.forEach(function (e) {
    const d = details[e.id];
    if (!d) return;
    e.fromSquare = true;
    if (d.topic) e.topic = d.topic;
    if (d.speaker) e.speaker = d.speaker;
    if (d.pdh > 0) e.pdh = d.pdh;
    if (d.where) e.location = d.where;
    if (/^\d{4}-\d{2}-\d{2}$/.test(d.date || '')) e.date = d.date;
  });
  const v = certValues_(CERT_TAB);
  events.forEach(function (e) {
    for (let i = 1; i < v.length; i++) if (String(v[i][CERT_C['Event ID']]) === e.id) {
      const r = certRowObj_(v[i]);
      e.topic = r.topic || e.topic; e.speaker = r.speaker || e.speaker; e.pdh = isNaN(certHours_(r.pdh)) ? e.pdh : certHours_(r.pdh); e.location = r.location || e.location;
      if (r.date) e.date = certDay_(r.date);
      e.fromSquare = false;
      break;
    }
  });
  const data = { events: events, pdh: s['Default PDH'] || 1, location: s['Default location'] || '' };
  const html = '<!doctype html><html><head><base target="_top"><style>' +
    'body{font-family:Arial,sans-serif;font-size:13px;color:#14233F;margin:0 4px}label{display:block;margin:10px 0 3px;font-weight:bold}' +
    'input,select{width:100%;box-sizing:border-box;padding:6px;font-size:13px}.row{display:flex;gap:10px}.row>div{flex:1}' +
    'p{color:#5A6882;margin:6px 0}button{margin-top:14px;padding:8px 16px;font-size:13px;background:#1B3A6B;color:#fff;border:0;border-radius:4px;cursor:pointer}' +
    '#msg{margin-top:10px;white-space:pre-wrap}.err{color:#B00020}</style></head><body>' +
    '<p>Adds one row to the Certificates tab for each person ticked as checked in. Nothing is made or emailed yet.</p>' +
    '<label for="ev">Event</label><select id="ev"></select><p id="src"></p>' +
    '<label for="topic">Presentation topic (printed on the certificate)</label><input id="topic">' +
    '<label for="speaker">Speaker (optional)</label><input id="speaker">' +
    '<div class="row"><div><label for="pdh">PDH hours</label><input id="pdh" type="number" step="0.25" min="0" max="8"></div>' +
    '<div><label for="date">Date</label><input id="date" type="date"></div></div>' +
    '<label for="loc">Location</label><input id="loc">' +
    '<button id="go">Add to Certificates tab</button><div id="msg"></div>' +
    '<script>const D=' + JSON.stringify(data).replace(/</g, '\\x3c') + ';const $=id=>document.getElementById(id);' +
    'D.events.forEach((e,i)=>{const o=document.createElement("option");o.value=i;o.textContent=(e.date||"?")+"  "+e.name+"  ("+e.count+" checked in)";$("ev").appendChild(o);});' +
    'function fill(){const e=D.events[$("ev").value];$("topic").value=e.topic||"";$("speaker").value=e.speaker||"";$("pdh").value=e.pdh==null?D.pdh:e.pdh;$("date").value=e.date||"";$("loc").value=e.location||D.location;$("src").textContent=e.fromSquare?"Filled in from the event on Square Online. Check it, and fill in anything blank.":"";}' +
    '$("ev").onchange=fill;fill();' +
    '$("go").onclick=()=>{const e=D.events[$("ev").value];$("go").disabled=true;$("msg").className="";$("msg").textContent="Working...";' +
    'google.script.run.withSuccessHandler(m=>{$("msg").textContent=m;$("go").disabled=false;}).withFailureHandler(x=>{$("msg").className="err";$("msg").textContent=x.message;$("go").disabled=false;})' +
    '.certPrepare({eventId:e.id,eventName:e.name,topic:$("topic").value,speaker:$("speaker").value,pdh:$("pdh").value,date:$("date").value,location:$("loc").value});};' +
    '</script></body></html>';
  ui.showModalDialog(HtmlService.createHtmlOutput(html).setWidth(480).setHeight(500), 'Prepare PDH certificates');
}

// event-details.json as { eventId: details }. Empty when it cannot be read; the chair then types the details.
function certDetails_() {
  try {
    const res = UrlFetchApp.fetch(CERT_DETAILS_URL, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return {};
    const out = {};
    (JSON.parse(res.getContentText()) || []).forEach(function (d) { if (d && d.id) out[String(d.id)] = d; });
    return out;
  } catch (e) { return {}; }
}

// Called from the Prepare dialog. Adds checked-in people not yet listed for the event, and updates the event
// details on rows not yet issued. With f.was (the details before, from the board), a value that differs from them was typed for that
// one person and is kept. Returns a message for the dialog.
function certPrepare(f) {
  f = f || {};
  const topic = String(f.topic || '').trim(), speaker = String(f.speaker || '').trim(), location = String(f.location || '').trim();
  const pdh = certHours_(f.pdh);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(f.date || ''));
  if (!f.eventId) throw new Error('Choose an event.');
  if (!topic) throw new Error('Enter the presentation topic. It is printed on the certificate.');
  if (isNaN(pdh)) throw new Error(CERT_HOURS_MSG);
  if (!m) throw new Error('Enter the event date.');
  const date = new Date(+m[1], +m[2] - 1, +m[3], 12);
  const people = certBuildRows_(f.eventId, certValues_('Check-ins'), certValues_('Attendees'));
  if (!people.length) throw new Error('No one is checked in for that event.');
  const sh = certTab_(CERT_TAB, CERT_HEAD);
  const v = sh.getDataRange().getValues();
  const have = {}, byId = {};
  people.forEach(function (p) { byId[p.attendeeId] = p; });
  let updated = 0, issued = 0, skipped = 0, emails = 0;
  for (let i = 1; i < v.length; i++) {
    if (String(v[i][CERT_C['Event ID']]) !== String(f.eventId)) continue;
    have[String(v[i][CERT_C['Attendee ID']])] = true;
    const status = String(v[i][CERT_C['Status']] || '').trim();
    if (status) { if (status === CERT_SKIPPED) skipped++; else issued++; continue; }
    // A blank email is filled from the latest Attendees tab (for example once the registration's email is found).
    const p = byId[String(v[i][CERT_C['Attendee ID']])];
    if (!String(v[i][CERT_C['Email']] || '').trim() && p && p.email) {
      sh.getRange(i + 1, CERT_C['Email'] + 1).setValue(certText_(p.email));
      if (/email/i.test(String(v[i][CERT_C['Note']] || ''))) sh.getRange(i + 1, CERT_C['Note'] + 1).setValue(p.note);
      emails++;
    }
    sh.getRange(i + 1, CERT_C['Date'] + 1).setValue(date);
    const vals = [[pdh, 'PDH', 'pdh'], [topic, 'Topic', 'topic'], [speaker, 'Speaker', 'speaker'], [location, 'Location', 'location']].map(function (x) {
      const cell = v[i][CERT_C[x[1]]], old = String(cell == null ? '' : cell).trim();
      return f.was && old && old !== String(f.was[x[2]]).trim() ? cell : x[0];
    });
    sh.getRange(i + 1, CERT_C['PDH'] + 1, 1, 4).setValues([vals.map(certText_)]);
    updated++;
  }
  const add = people.filter(function (p) { return !have[p.attendeeId]; }).map(function (p) {
    return ['', f.eventId, f.eventName || '', date, p.name, p.email, pdh, topic, speaker, location, p.attendeeId, p.note, '', '', ''].map(certText_);
  });
  if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, CERT_HEAD.length).setValues(add);
  const flagged = add.filter(function (r) { return r[CERT_C['Note']]; }).length;
  return 'Added ' + add.length + ' ' + (add.length === 1 ? 'person' : 'people') + ' to the Certificates tab' +
    (updated ? '; updated ' + updated + ' already listed' : '') + (issued ? '; ' + issued + ' already issued (left as is)' : '') + (skipped ? '; ' + skipped + ' left out' : '') + '.' +
    (emails ? '\nFilled in ' + emails + ' missing email' + (emails === 1 ? '' : 's') + ' from the Attendees tab.' : '') +
    (flagged ? '\n' + flagged + ' have a note to check (missing email or additional attendee).' : '') +
    '\n\nCheck the names and emails on the Certificates tab. Add walk-ins as new rows (copy the event columns). ' +
    'Delete anyone who should not get one. Then choose APWA PDH > Make certificates + Gmail drafts.';
}

// ---------- Presenter PDH & PDH Index ----------

function certDriveFileId_(s) {
  const str = String(s || '').trim();
  if (!str) return '';
  const mPath = /\/d\/([-\w]+)/.exec(str);
  if (mPath) return mPath[1];
  const mParam = /[?&]id=([-\w]+)/.exec(str);
  if (mParam) return mParam[1];
  return certIdOf_(str) || (/^[-\w]+$/.test(str) ? str : '');
}

// Upserts issued certificate rows (keyed by Cert ID) into the PDH Index tab.
// Accepts objects ({ certId, email, name, event, date, topic, pdh, driveFileId/drive_file_id/pdfUrl, issuedAt })
// or raw Certificates-tab row arrays.
function certSyncPdhIndex_(rows) {
  if (!rows || !rows.length) return 0;
  const sh = certTab_(CERT_PDH_INDEX_TAB, CERT_PDH_INDEX_HEAD);
  const v = sh.getDataRange().getValues();
  const byId = {};
  for (let i = 1; i < v.length; i++) {
    const id = String(v[i][CERT_PDH_C['Cert ID']] || '').trim();
    if (id) byId[id] = i;
  }
  const toAppend = [], pendingIdx = {};
  let count = 0;
  rows.forEach(function (item) {
    if (!item) return;
    let certId, email, name, event, rawDate, topic, rawPdh, rawDrive, rawIssued;
    if (Array.isArray(item)) {
      certId = String(item[CERT_C['Cert ID']] || '').trim();
      email = String(item[CERT_C['Email']] || '').trim();
      name = String(item[CERT_C['Name']] || '').trim();
      event = String(item[CERT_C['Event']] || '').trim();
      rawDate = item[CERT_C['Date']];
      topic = String(item[CERT_C['Topic']] || '').trim();
      rawPdh = item[CERT_C['PDH']];
      rawDrive = item[CERT_C['PDF']];
      rawIssued = item[CERT_C['Issued']];
    } else {
      certId = String(item.certId || item.id || item['Cert ID'] || '').trim();
      email = String(item.email || item.Email || '').trim();
      name = String(item.name || item.Name || '').trim();
      event = String(item.event || item.Event || item.eventName || '').trim();
      rawDate = item.date !== undefined ? item.date : item.Date;
      topic = String(item.topic || item.Topic || '').trim();
      rawPdh = item.pdh !== undefined ? item.pdh : item.PDH;
      rawDrive = item.drive_file_id || item.driveFileId || item['Drive File ID'] || item.pdfUrl || item.pdf || item.PDF || '';
      rawIssued = item.issuedAt || item.issued || item['Issued At'];
    }
    if (!certId) return;
    const driveFileId = certDriveFileId_(rawDrive);
    const dateStr = certIsDate_(rawDate) || /^\d{4}-\d{2}-\d{2}$/.test(String(rawDate || '').trim())
      ? certDay_(rawDate)
      : String(rawDate || '').trim();
    const pdhVal = (rawPdh === '' || rawPdh == null) ? '' : (isFinite(Number(rawPdh)) ? Number(rawPdh) : String(rawPdh));
    let issuedAt = new Date();
    if (Object.prototype.toString.call(rawIssued) === '[object Date]' && !isNaN(rawIssued.getTime())) issuedAt = rawIssued;
    else {
      const iso = certIso_(rawIssued);
      if (iso) issuedAt = iso;
    }
    const record = [
      certText_(certId),
      certText_(email.toLowerCase()),
      certText_(name),
      certText_(event),
      certText_(dateStr),
      certText_(topic),
      pdhVal,
      certText_(driveFileId),
      issuedAt,
    ];
    if (Object.prototype.hasOwnProperty.call(byId, certId)) {
      sh.getRange(byId[certId] + 1, 1, 1, CERT_PDH_INDEX_HEAD.length).setValues([record]);
    } else if (Object.prototype.hasOwnProperty.call(pendingIdx, certId)) {
      toAppend[pendingIdx[certId]] = record;
    } else {
      pendingIdx[certId] = toAppend.length;
      toAppend.push(record);
    }
    count++;
  });
  if (toAppend.length) sh.getRange(sh.getLastRow() + 1, 1, toAppend.length, CERT_PDH_INDEX_HEAD.length).setValues(toAppend);
  return count;
}

// Appends a Presenter PDH row to the Certificates tab (with a form object), or opens the dialog from the Sheet menu.
function certAddPresenterRow(f) {
  if (!f || typeof f !== 'object') {
    const ui = SpreadsheetApp.getUi();
    const s = certSettings_();
    const details = certDetails_();
    const events = Object.keys(details).map(function (id) { return details[id]; })
      .sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); })
      .slice(0, 12);
    const data = { events: events, pdh: s['Default PDH'] || 1, location: s['Default location'] || '', today: certDay_(new Date()) };
    const html = '<!doctype html><html><head><base target="_top"><style>' +
      'body{font-family:Arial,sans-serif;font-size:13px;color:#14233F;margin:0 4px}label{display:block;margin:9px 0 3px;font-weight:bold}' +
      'input,select{width:100%;box-sizing:border-box;padding:6px;font-size:13px}.row{display:flex;gap:10px}.row>div{flex:1}' +
      'p{color:#5A6882;margin:6px 0}button{margin-top:14px;padding:8px 16px;font-size:13px;background:#1B3A6B;color:#fff;border:0;border-radius:4px;cursor:pointer}' +
      '#msg{margin-top:10px;white-space:pre-wrap}.err{color:#B00020}</style></head><body>' +
      '<p>Adds a Presenter PDH row to the Certificates tab. Run Make certificates afterwards to generate the PDF.</p>' +
      '<label for="ev">Event (optional preset)</label><select id="ev"><option value="">Custom event...</option></select>' +
      '<label for="ename">Event name</label><input id="ename" value="APWA Northern Branch Luncheon">' +
      '<label for="name">Presenter name</label><input id="name">' +
      '<label for="email">Presenter email (optional)</label><input id="email" type="email">' +
      '<label for="topic">Presentation topic</label><input id="topic">' +
      '<div class="row"><div><label for="pdh">PDH hours</label><input id="pdh" type="number" step="0.25" min="0" max="8"></div>' +
      '<div><label for="date">Date</label><input id="date" type="date"></div></div>' +
      '<label for="loc">Location</label><input id="loc">' +
      '<button id="go">Add presenter row</button><div id="msg"></div>' +
      '<script>const D=' + JSON.stringify(data).replace(/</g, '\\x3c') + ';const $=id=>document.getElementById(id);' +
      'D.events.forEach((e,i)=>{const o=document.createElement("option");o.value=i;o.textContent=(e.date||"?")+"  "+(e.name||e.id);$("ev").appendChild(o);});' +
      '$("pdh").value=D.pdh;$("date").value=D.today;$("loc").value=D.location;' +
      '$("ev").onchange=()=>{const idx=$("ev").value;if(idx==="")return;const e=D.events[idx];$("ename").value=e.name||"";$("name").value=e.speaker||$("name").value;$("topic").value=e.topic||$("topic").value;$("pdh").value=e.pdh||D.pdh;$("date").value=e.date||D.today;$("loc").value=e.where||D.location;};' +
      '$("go").onclick=()=>{const idx=$("ev").value;const e=idx!==""?D.events[idx]:null;$("go").disabled=true;$("msg").className="";$("msg").textContent="Working...";' +
      'google.script.run.withSuccessHandler(m=>{$("msg").textContent=m;$("go").disabled=false;}).withFailureHandler(x=>{$("msg").className="err";$("msg").textContent=x.message;$("go").disabled=false;})' +
      '.certAddPresenterRow({eventId:e?e.id:"",eventName:$("ename").value,name:$("name").value,email:$("email").value,topic:$("topic").value,pdh:$("pdh").value,date:$("date").value,location:$("loc").value});};' +
      '</script></body></html>';
    ui.showModalDialog(HtmlService.createHtmlOutput(html).setWidth(480).setHeight(540), 'Add presenter PDH row');
    return;
  }
  const s = certSettings_();
  const name = String(f.name || '').trim();
  const email = String(f.email || '').trim();
  const topic = String(f.topic || '').trim();
  const eventName = String(f.eventName || f.event || 'Presenter PDH').trim();
  const speaker = String(f.speaker || name).trim();
  const location = String(f.location != null && f.location !== '' ? f.location : (s['Default location'] || '')).trim();
  const rawPdh = (f.pdh !== undefined && f.pdh !== '') ? f.pdh : (s['Default PDH'] || 1);
  const pdh = certHours_(rawPdh);
  if (!name) throw new Error('Enter the presenter name.');
  if (email && !certEmailOk_(email)) throw new Error('Presenter email looks wrong.');
  if (!topic) throw new Error('Enter the presentation topic.');
  if (isNaN(pdh)) throw new Error(CERT_HOURS_MSG);
  let dateObj;
  if (Object.prototype.toString.call(f.date) === '[object Date]' && !isNaN(f.date.getTime())) {
    dateObj = f.date;
  } else {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(f.date || '').trim());
    if (!m) throw new Error('Enter the event date (YYYY-MM-DD).');
    dateObj = new Date(+m[1], +m[2] - 1, +m[3], 12);
  }
  const eventId = String(f.eventId || ('PRES-' + certDay_(dateObj, 'yyyyMMdd'))).trim();
  const note = String(f.note || 'Presenter PDH').trim();
  const sh = certTab_(CERT_TAB, CERT_HEAD);
  const attendeeId = String(f.attendeeId || ('PRES-' + certDay_(dateObj, 'yyyyMMdd') + '-' + sh.getLastRow())).trim();
  const row = ['', eventId, eventName, dateObj, name, email, pdh, topic, speaker, location, attendeeId, note, '', '', ''].map(certText_);
  sh.appendRow(row);
  return 'Added presenter PDH row for ' + name + ' (' + eventName + ').';
}

// ---------- Archive ----------
// Moves one past event's rows off this Sheet into its own Google Sheet in the "Luncheon Archive" folder.
// Rows are deleted here only after they have been read back from the archive Sheet.

const CERT_ARCHIVE_TABS = [
  { name: 'Attendees', event: 16, key: function (r) { return String(r[15]); } },
  { name: 'Check-ins', event: 0, key: function (r) { return String(r[2]); } },
  { name: CERT_TAB, event: 1, key: function (r) { return String(r[CERT_C['Attendee ID']] || [r[CERT_C['Name']], r[CERT_C['Email']], r[CERT_C['Cert ID']]].join('|')); } },
];

// Events with rows here that ended long enough ago that the hourly update no longer sends them (date before
// yesterday), newest first. The date comes from Square, else the certificates, else the check-ins.
function certArchivable_(details) {
  const by = {};
  CERT_ARCHIVE_TABS.forEach(function (t) {
    const v = certValues_(t.name);
    for (let i = 1; i < v.length; i++) {
      const id = String(v[i][t.event] || '');
      if (!id) continue;
      const e = by[id] || (by[id] = { id: id, name: '', date: '' });
      if (t.name === CERT_TAB) {
        e.name = e.name || String(v[i][CERT_C['Event']] || '');
        if (v[i][CERT_C['Date']]) e.date = e.date || certDay_(v[i][CERT_C['Date']]);
      } else e.name = e.name || String(v[i][1] || '');
    }
  });
  certEventsFromChecks_(certValues_('Check-ins')).forEach(function (c) { if (by[c.id] && !by[c.id].date) by[c.id].date = c.date; });
  const cutoff = certDay_(new Date(certNow_().getTime() - 86400000));
  return Object.keys(by).map(function (id) {
    const e = by[id], d = details[id] || {};
    return { id: id, name: d.name || e.name || id, date: d.date || e.date };
  }).filter(function (e) { return e.date && e.date < cutoff; })
    .sort(function (a, b) { return b.date.localeCompare(a.date); });
}

// Checked-in people (by attendee id) with no certificate made yet.
function certUncertified_(eventId) {
  const done = {};
  const c = certValues_(CERT_TAB);
  for (let i = 1; i < c.length; i++) if (String(c[i][CERT_C['Event ID']]) === eventId && String(c[i][CERT_C['Status']] || '').trim()) done[String(c[i][CERT_C['Attendee ID']])] = true;
  return certValues_('Check-ins').filter(function (r) { return String(r[0]) === eventId && r[4] === true && !done[String(r[2])]; }).length;
}

function certArchiveFolder_() {
  const s = certSettings_();
  try { return DriveApp.getFolderById(certIdOf_(s['Archive folder'])); } catch (e) { /* not made yet, or deleted */ }
  const home = certHome_(), old = home.getFoldersByName('Luncheon Archive');
  const folder = old.hasNext() ? old.next() : home.createFolder('Luncheon Archive');
  certSetSetting_('Archive folder', folder.getUrl());
  return folder;
}

// Copies the event into "<date> <event name>" (adding to it if it is already there), then removes it from here.
function certArchiveEvent_(ev) {
  const folder = certArchiveFolder_();
  const name = ev.date + ' ' + ev.name;
  const found = folder.getFilesByName(name);
  let book;
  if (found.hasNext()) book = SpreadsheetApp.openById(found.next().getId());
  else {
    book = SpreadsheetApp.create(name);
    DriveApp.getFileById(book.getId()).moveTo(folder);
    book.getSheets()[0].setName(CERT_ARCHIVE_TABS[0].name);
  }
  const moved = [];
  CERT_ARCHIVE_TABS.forEach(function (t) {
    const v = certValues_(t.name);
    const mine = v.slice(1).filter(function (r) { return String(r[t.event]) === ev.id; });
    const sh = book.getSheetByName(t.name) || book.insertSheet(t.name);
    if (!mine.length) return;
    const head = v[0], width = head.length;
    const rows = {};
    const fit = function (r) { const x = r.slice(0, width); while (x.length < width) x.push(''); rows[t.key(x)] = x; };
    if (sh.getLastRow() > 1) sh.getDataRange().getValues().slice(1).forEach(fit);
    mine.forEach(fit);
    const all = [head].concat(Object.keys(rows).map(function (k) { return rows[k]; })).map(function (r) { return r.map(certText_); });
    sh.clearContents();
    sh.getRange(1, 1, all.length, width).setValues(all);
    sh.getRange(1, 1, 1, width).setFontWeight('bold');
    sh.setFrozenRows(1);
    if (!sh.getFilter()) sh.getDataRange().createFilter();
    sh.autoResizeColumns(1, width);
    SpreadsheetApp.flush();
    const back = {};
    sh.getDataRange().getValues().slice(1).forEach(function (r) { back[t.key(r)] = true; });
    if (!mine.every(function (r) { return back[t.key(r)]; })) throw new Error('The copy of the ' + t.name + ' tab is incomplete. Nothing was removed.');
    moved.push({ tab: t, count: mine.length });
  });
  // Before deleting rows: (a) backfill issued certs into PDH Index, and (b) write/update Event Snapshots.
  const roMine = certValues_('Attendees').slice(1).filter(function (r) { return String(r[16]) === ev.id; });
  const ckMine = certValues_('Check-ins').slice(1).filter(function (r) { return String(r[0]) === ev.id; });
  const certMine = certValues_(CERT_TAB).slice(1).filter(function (r) { return String(r[CERT_C['Event ID']]) === ev.id; });
  const issuedCertRows = certMine.filter(function (r) { return String(r[CERT_C['Cert ID']] || '').trim(); });
  if (issuedCertRows.length) certSyncPdhIndex_(issuedCertRows);
  certWriteSnapshot_(ev, roMine, ckMine, certMine);
  // Certificate numbers count up per date, so remember the last one used once its rows are gone.
  const prefix = 'NN-' + ev.date.replace(/-/g, '') + '-';
  const used = certUsedIds_().filter(function (id) { return id.indexOf(prefix) === 0; }).sort();
  if (used.length) certSetSetting_('Last number ' + prefix.slice(0, -1), used[used.length - 1]);
  moved.forEach(function (m) {
    const sh = certSs_().getSheetByName(m.tab.name);
    const v = sh.getDataRange().getValues();   // read again: the hourly update may have rewritten the tab
    for (let i = v.length - 1; i >= 1; i--) {
      if (String(v[i][m.tab.event]) !== ev.id) continue;
      try { sh.deleteRow(i + 1); } catch (e) { sh.getRange(i + 1, 1, 1, v[i].length).clearContent(); }   // Sheets keeps at least one unfrozen row
    }
  });
  return { url: book.getUrl(), counts: moved.map(function (m) { return m.tab.name + ' ' + m.count; }).join(', ') };
}

function certIsIssued_(r) {
  const st = String(r[CERT_C['Status']] || '').trim();
  return st !== CERT_SKIPPED && !!(st || String(r[CERT_C['Cert ID']] || '').trim());
}

function certWriteSnapshot_(ev, roMine, ckMine, certMine) {
  const registered = roMine.length;
  const ckCheckedIds = {};
  let checkedIn = 0;
  ckMine.forEach(function (r) {
    if (r[4] === true) {
      checkedIn++;
      const id = String(r[2] || '').trim();
      if (id) ckCheckedIds[id] = true;
    }
  });
  let noShow = 0;
  if (roMine.length) {
    const hasIds = roMine.some(function (r) { return String(r[15] || '').trim(); });
    if (hasIds) {
      roMine.forEach(function (r) {
        const id = String(r[15] || '').trim();
        const checked = (id && ckCheckedIds[id]) || String(r[12] || '').trim().toLowerCase() === 'yes';
        if (!checked) noShow++;
      });
    } else {
      noShow = Math.max(0, registered - checkedIn);
    }
  }
  const pdhIssued = certMine.filter(certIsIssued_).length;
  const sh = certTab_(CERT_SNAPSHOTS_TAB, CERT_SNAPSHOTS_HEAD);
  const v = sh.getDataRange().getValues();
  const now = new Date();
  for (let i = 1; i < v.length; i++) {
    if (String(v[i][CERT_SNAP_C['Event ID']] || '').trim() === String(ev.id)) {
      const prevReg = Number(v[i][CERT_SNAP_C['Registered']]) || 0;
      const prevChecked = Number(v[i][CERT_SNAP_C['Checked In']]) || 0;
      const prevNoShow = Number(v[i][CERT_SNAP_C['No Show']]) || 0;
      const prevPdh = Number(v[i][CERT_SNAP_C['PDH Issued']]) || 0;
      const merged = [
        certText_(ev.id),
        certText_(ev.name || String(v[i][CERT_SNAP_C['Event']] || '')),
        certText_(ev.date || String(v[i][CERT_SNAP_C['Date']] || '')),
        prevReg + registered,
        prevChecked + checkedIn,
        Math.max(0, prevNoShow + noShow),
        prevPdh + pdhIssued,
        now,
      ];
      sh.getRange(i + 1, 1, 1, CERT_SNAPSHOTS_HEAD.length).setValues([merged]);
      return;
    }
  }
  sh.appendRow([certText_(ev.id), certText_(ev.name), certText_(ev.date), registered, checkedIn, noShow, pdhIssued, now]);
}

// Every certificate number in use: on the Certificates tab, plus the last one of each archived date.
function certUsedIds_() {
  const s = certSettings_();
  return certValues_(CERT_TAB).slice(1).map(function (r) { return String(r[CERT_C['Cert ID']] || '').trim(); })
    .concat(Object.keys(s).filter(function (k) { return /^Last number /.test(k); }).map(function (k) { return String(s[k]).trim(); }))
    .filter(String);
}

function certArchive() {
  const ui = SpreadsheetApp.getUi();
  const events = certArchivable_(certDetails_());
  if (!events.length) { ui.alert('Nothing to archive', 'An event can be archived two days after it was held.', ui.ButtonSet.OK); return; }
  const pick = ui.prompt('Archive a past event', events.map(function (e, i) { return (i + 1) + '.  ' + e.date + '  ' + e.name; }).join('\n') + '\n\nType the number of the event to archive:', ui.ButtonSet.OK_CANCEL);
  if (pick.getSelectedButton() !== ui.Button.OK) return;
  const ev = events[Number(String(pick.getResponseText()).trim()) - 1];
  if (!ev) { ui.alert('That is not a number on the list. Nothing was changed.'); return; }
  const missing = certUncertified_(ev.id);
  const go = ui.alert('Archive ' + ev.name + '?',
    'Its rows move from this Sheet into their own Sheet in the Luncheon Archive folder.' +
    (missing ? '\n\nWARNING: ' + missing + ' checked-in ' + (missing === 1 ? 'person has' : 'people have') + ' no certificate yet. After archiving you cannot make it from here.' : ''),
    ui.ButtonSet.YES_NO);
  if (go !== ui.Button.YES) return;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  let done;
  try { done = certArchiveEvent_(ev); } finally { lock.releaseLock(); }
  ui.alert('Archived', ev.date + ' ' + ev.name + '\n\nRows moved: ' + done.counts + '\n\n' + done.url, ui.ButtonSet.OK);
}

// ---------- Make ----------

function certMakeWithDrafts() { certMake_(true); }
function certMakePdfOnly() { certMake_(false); }

// Events with check-ins in the last CERT_AUTO_DAYS days that have no rows on the Certificates tab yet.
// Make adds these by itself (details from Square), so a normal luncheon needs no Prepare step. Events already on
// the tab are left alone, so people deleted there stay deleted. Events with no topic on Square need Prepare.
const CERT_AUTO_DAYS = 45;
function certNow_() { return new Date(); }

function certAutoEvents_(s) {
  const prepared = {};
  const v = certTab_(CERT_TAB, CERT_HEAD).getDataRange().getValues();
  for (let i = 1; i < v.length; i++) prepared[String(v[i][CERT_C['Event ID']])] = true;
  const since = certDay_(new Date(certNow_().getTime() - CERT_AUTO_DAYS * 86400000));
  const fresh = certEventsFromChecks_(certValues_('Check-ins')).filter(function (e) { return !prepared[e.id] && e.date >= since; });
  if (!fresh.length) return { ready: [], needTopic: [] };
  const details = certDetails_();
  const out = { ready: [], needTopic: [] };
  fresh.forEach(function (e) {
    const d = details[e.id] || {};
    const form = {
      eventId: e.id, eventName: e.name, topic: d.topic || '', speaker: d.speaker || '',
      pdh: d.pdh > 0 ? d.pdh : (Number(s['Default PDH']) || 1),
      date: /^\d{4}-\d{2}-\d{2}$/.test(d.date || '') ? d.date : e.date,
      location: d.where || s['Default location'] || '',
    };
    (form.topic ? out.ready : out.needTopic).push({ event: e, form: form });
  });
  return out;
}

function certTodo_(v) {
  const todo = [];
  for (let i = 1; i < v.length; i++) if (!String(v[i][CERT_C['Status']] || '').trim() && String(v[i][CERT_C['Name']] || '').trim()) todo.push(i);
  return todo;
}

// Makes one certificate (Sheet row i + 1): number, PDF, Gmail draft, Status. The APWA PDH menu and the board page both use it,
// and they cannot lock each other out, so the row is read again first. Returns its Status, or '' when it was finished meanwhile.
function certIssue_(sh, i, was, ctx) {
  const now = sh.getRange(i + 1, 1, 1, CERT_HEAD.length).getValues()[0];
  if (['Event ID', 'Attendee ID', 'Name'].some(function (c) { return String(now[CERT_C[c]]) !== String(was[CERT_C[c]]); })) throw new Error('the rows have moved. Run it again');
  if (String(now[CERT_C['Status']] || '').trim()) return '';
  const row = certRowObj_(now);
  if (!row.id) { row.id = certNextId_(row.date, certUsedIds_()); sh.getRange(i + 1, CERT_C['Cert ID'] + 1).setValue(row.id); }
  const map = certMap_(row, ctx.s);
  const pdf = certPdf_(ctx.tplId, certEventFolder_(ctx.root, row), row, map);
  let status = 'PDF only';
  if (ctx.drafts) {
    if (certEmailOk_(row.email)) {
      const fbUrl = /^\s*(no|n|false|off)\s*$/i.test(String(ctx.s['Feedback link in email'])) ? '' : CERT_FEEDBACK_URL + '?e=' + encodeURIComponent(row.eventId || '');
      const text = certFill_(ctx.s['Email message'], map) + (fbUrl ? '\n\nHow was the luncheon? 1-minute feedback: ' + fbUrl : '');
      const html = fbUrl ? certHtml_(certFill_(ctx.s['Email message'], map)) + '<br><br>How was the luncheon? <a href="' + fbUrl + '">1-minute feedback</a>' : certHtml_(text);
      const opts = { attachments: [pdf.getBlob()], name: ctx.s['Provider'] || 'APWA Northern Branch', htmlBody: html + (ctx.gsig ? '<br><br>' + ctx.gsig : '') };
      if (certEmailOk_(ctx.s['Reply-to email'])) opts.replyTo = String(ctx.s['Reply-to email']).trim();
      GmailApp.createDraft(row.email, certFill_(ctx.s['Email subject'], map), text + (ctx.gsig ? '\n\n' + certPlain_(ctx.gsig) : ''), opts);
      status = 'Gmail draft saved';
    } else status = row.email ? 'PDF only (email looks wrong)' : 'PDF only (no email)';
  }
  const issuedAt = new Date();
  sh.getRange(i + 1, CERT_C['Status'] + 1, 1, 3).setValues([[status, pdf.getUrl(), issuedAt]]);
  certSyncPdhIndex_([{
    certId: row.id,
    email: row.email,
    name: row.name,
    event: row.event,
    date: row.date,
    topic: row.topic,
    pdh: row.pdh,
    driveFileId: pdf.getId(),
    issuedAt: issuedAt,
  }]);
  return status;
}

function certMake_(drafts) {
  const ui = SpreadsheetApp.getUi();
  const s = certSettings_();
  const tplId = certIdOf_(s['Template document']), rootId = certIdOf_(s['Certificates folder']);
  if (!tplId || !rootId) { ui.alert('Run APWA PDH > Set up certificates first.'); return; }
  const sh = certTab_(CERT_TAB, CERT_HEAD);
  const auto = certAutoEvents_(s);
  const needTopicMsg = auto.needTopic.length ? '\n\nNot added (no topic on Square yet): ' + auto.needTopic.map(function (a) { return a.event.name; }).join(', ') +
    '. Use APWA PDH > Prepare certificates for an event... to enter the topic.' : '';
  let v = sh.getDataRange().getValues();
  let todo = certTodo_(v);
  if (!todo.length && !auto.ready.length) {
    ui.alert('Nothing to make', 'Every row on the Certificates tab already has a Status, and there is no new event with check-ins to add. To redo a row, clear its Status cell.' + needTopicMsg, ui.ButtonSet.OK);
    return;
  }
  const addCount = auto.ready.reduce(function (n, a) { return n + a.event.count; }, 0);
  const addMsg = auto.ready.map(function (a) {
    return '- ' + a.event.name + ' (' + a.form.date + '): ' + a.event.count + ' checked in. Topic: ' + a.form.topic + (a.form.speaker ? '. Speaker: ' + a.form.speaker : '') + '. PDH: ' + certFmtPdh_(a.form.pdh);
  }).join('\n');
  const total = todo.length + addCount;
  const go = ui.alert('Make about ' + total + ' certificate' + (total === 1 ? '' : 's') + (drafts ? ' and Gmail drafts' : '') + '?',
    (addMsg ? 'Adding from check-ins, with details from Square:\n' + addMsg + '\n\n' : '') +
    (todo.length ? todo.length + ' row' + (todo.length === 1 ? '' : 's') + ' already on the Certificates tab without a Status.\n\n' : '') +
    (drafts ? 'Drafts are saved in this Google account\'s Gmail. Nothing is sent.' : 'PDFs only, saved to Drive. No email.') + needTopicMsg, ui.ButtonSet.YES_NO);
  if (go !== ui.Button.YES) return;
  const prepNotes = [];
  auto.ready.forEach(function (a) {
    try { certPrepare(a.form); } catch (e) { prepNotes.push(a.event.name + ': ' + (e && e.message || e)); }
  });
  if (auto.ready.length) { v = sh.getDataRange().getValues(); todo = certTodo_(v); }
  const refreshed = certRefreshBlanks_(sh, v, todo);
  const root = DriveApp.getFolderById(rootId);
  // The default Gmail signature of this account, added to each draft (Gmail only adds it in its own compose window).
  const gsig = drafts ? certGmailSignature_() : '';
  const ctx = { s: s, tplId: tplId, root: root, gsig: gsig, drafts: drafts };
  const t0 = Date.now();
  let made = 0, drafted = 0, left = 0;
  const problems = [];
  for (let k = 0; k < todo.length; k++) {
    const i = todo[k];
    if (Date.now() - t0 > CERT_TIME_LIMIT_MS) { left = todo.length - k; break; }
    const row = certRowObj_(v[i]);
    const bad = certRowProblem_(row);
    if (bad) { problems.push('Row ' + (i + 1) + ' (' + (row.name || '?') + '): ' + bad); continue; }
    try {
      const status = certIssue_(sh, i, v[i], ctx);
      if (!status) continue;
      if (status === 'Gmail draft saved') drafted++;
      made++;
    } catch (e) { problems.push('Row ' + (i + 1) + ' (' + row.name + '): ' + (e && e.message || e)); }
    SpreadsheetApp.flush();
  }
  ui.alert('Certificates',
    (refreshed ? 'Filled in ' + refreshed + ' blank topic/speaker cell' + (refreshed === 1 ? '' : 's') + ' from Square Online.\n\n' : '') +
    'Made ' + made + ' certificate' + (made === 1 ? '' : 's') + (drafts ? ', saved ' + drafted + ' Gmail draft' + (drafted === 1 ? '' : 's') + ' (open Gmail > Drafts to review and send)' : '') + '.' +
    (drafted && gsig === null ? '\n\nYour Gmail signature was not added: in Apps Script, click + next to Services, choose Gmail API, click Add, then save. Drafts made from then on get it.' : '') +
    (drafted && gsig === '' ? '\n\nThis Gmail account has no signature set (Gmail > Settings > See all settings > Signature), so none was added.' : '') +
    (left ? '\n\n' + left + ' still to do: this run reached the time limit. Choose the same menu item again to continue.' : '') +
    (prepNotes.length ? '\n\nCould not add: ' + prepNotes.join('; ') : '') +
    (problems.length ? '\n\nSkipped:\n' + problems.join('\n') + '\n\nFix those rows and run it again; finished rows are not redone.' : ''),
    ui.ButtonSet.OK);
}

// ---------- The board page (apwann.org/board, Certificates tab) ----------
// This file is also part of the "APWA Check-In" project, whose web app passes the board's cert-* requests here (checkin.gs checks
// the key first). They work on the same Certificates tab as the menu, so the menu can finish what the board started and back.

const CERT_SKIPPED = 'Skipped';           // a Status: this person gets no certificate
const CERT_BATCH = 3, CERT_BATCH_MS = 10000;   // small batches: the board shows progress, and check-ins wait only briefly

function certBoard_(b) {
  try {
    const run = { 'cert-list': certBoardList_, 'cert-prepare': certBoardPrepare_, 'cert-save': certBoardSave_, 'cert-add': certBoardAdd_, 'cert-status': certBoardStatus_, 'cert-approve': certBoardApprove_, 'cert-reopen': certBoardReopen_, 'cert-make': certBoardMake_ }[b.op];
    if (!run) return { ok: false, error: 'op' };
    const out = run(b) || {};
    out.ok = true;
    return Object.assign(out, certBoardView_(String(b.eventId || '')));
  } catch (e) {
    const msg = String(e && e.message || e);
    return { ok: false, error: /permission|authori[sz]ation/i.test(msg)
      ? 'Google has not approved making certificates here yet. Open the APWA Check-In project at script.google.com, run setup, and allow access to Google Docs. (' + msg.slice(0, 200) + ')' : msg };
  }
}
function certBoardList_() { return {}; }

// Luncheons moved to their own Sheet by Archive, from the Event Snapshots tab: { id, name, date }.
function certArchived_() {
  return certValues_(CERT_SNAPSHOTS_TAB).slice(1).map(function (r) {
    const d = r[CERT_SNAP_C['Date']];
    return { id: String(r[CERT_SNAP_C['Event ID']] || '').trim(), name: String(r[CERT_SNAP_C['Event']] || ''), date: d && certIsDate_(certDate_(d)) ? certDay_(d) : '', count: 0 };
  }).filter(function (e) { return e.id; });
}

// Copies an archived luncheon's certificates back to the Certificates tab, so one can be made again or someone added.
// The archive keeps its copy; archiving again updates it.
function certBoardReopen_(b) {
  const id = String(b.eventId || ''), ev = certArchived_().filter(function (e) { return e.id === id; })[0];
  if (!ev) throw new Error('That luncheon is not in the archive.');
  const found = certArchiveFolder_().getFilesByName(ev.date + ' ' + ev.name);
  if (!found.hasNext()) throw new Error('Could not find "' + ev.date + ' ' + ev.name + '" in the Luncheon Archive folder. Was it renamed or moved?');
  const old = SpreadsheetApp.openById(found.next().getId()).getSheetByName(CERT_TAB);
  const tab = CERT_ARCHIVE_TABS.filter(function (t) { return t.name === CERT_TAB; })[0], have = {};
  const sh = certTab_(CERT_TAB, CERT_HEAD);
  certEventRows_(sh.getDataRange().getValues(), id).forEach(function (x) { have[tab.key(x.r)] = true; });
  const rows = (old ? old.getDataRange().getValues() : []).slice(1).map(function (r) {
    const x = r.slice(0, CERT_HEAD.length);
    while (x.length < CERT_HEAD.length) x.push('');
    return x;
  }).filter(function (r) { return String(r[CERT_C['Event ID']]) === id && !have[tab.key(r)]; });
  if (!rows.length) return { message: 'No certificates were made for this luncheon. Add someone below.' };
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, CERT_HEAD.length).setValues(rows.map(function (r) { return r.map(certText_); }));
  // Archiving adds its count to the snapshot, so take these off until then.
  const issued = rows.filter(certIsIssued_).length, snap = certSs_().getSheetByName(CERT_SNAPSHOTS_TAB), v = snap.getDataRange().getValues();
  for (let i = 1; i < v.length; i++) if (String(v[i][CERT_SNAP_C['Event ID']]).trim() === id) {
    snap.getRange(i + 1, CERT_SNAP_C['PDH Issued'] + 1).setValue(Math.max(0, (Number(v[i][CERT_SNAP_C['PDH Issued']]) || 0) - issued));
    break;
  }
  return { message: 'Reopened ' + ev.name + '.' };
}

// The rows of one event on the Certificates tab: [{ i, r }], i = index in v (Sheet row i + 1).
function certEventRows_(v, eventId) {
  const out = [];
  for (let i = 1; i < v.length; i++) if (String(v[i][CERT_C['Event ID']]) === eventId) out.push({ i: i, r: v[i] });
  return out;
}
// Tells rows apart when the Sheet was sorted or edited since the board loaded it.
function certRowKey_(r) { return ['Event ID', 'Attendee ID', 'Name', 'Email'].map(function (c) { return String(r[CERT_C[c]]); }).join('|'); }
function certFindRow_(v, b) {
  const i = Number(b.row) - 1, key = String(b.rowKey || '');
  if (i > 0 && v[i] && certRowKey_(v[i]) === key) return i;
  const hit = [];
  for (let k = 1; k < v.length; k++) if (certRowKey_(v[k]) === key) hit.push(k);
  if (hit.length !== 1) throw new Error('That person\'s row was changed in the Sheet. Reload the list and try again.');
  return hit[0];
}

// An event's details: what most of its rows say (one person's own topic or hours do not count), else Square, else PDH Settings.
function certEventInfo_(eventId, rows, checks) {
  const s = certSettings_();
  const most = function (col, text) {
    const n = {}; let best = '';
    rows.forEach(function (x) { const t = text(x.r[CERT_C[col]]); if (t) { n[t] = (n[t] || 0) + 1; if (!best || n[t] > n[best]) best = t; } });
    return best;
  };
  const str = function (x) { return x == null ? '' : String(x).trim(); };
  const ck = checks.filter(function (e) { return e.id === eventId; })[0] || {};
  const d = rows.length ? {} : certDetails_()[eventId] || {};
  return {
    id: eventId,
    name: most('Event', str) || ck.name || '',
    date: most('Date', function (x) { return x && certIsDate_(certDate_(x)) ? certDay_(x) : ''; }) || (/^\d{4}-\d{2}-\d{2}$/.test(d.date || '') ? d.date : ck.date || ''),
    topic: most('Topic', str) || str(d.topic),
    speaker: rows.length ? most('Speaker', str) : str(d.speaker),
    pdh: !isNaN(certHours_(most('PDH', str))) ? certHours_(most('PDH', str)) : (d.pdh > 0 ? Number(d.pdh) : Number(s['Default PDH']) || 1),
    location: most('Location', str) || str(d.where) || str(s['Default location']),
    fromSquare: !rows.length && !!d.topic,
  };
}

// Everything the tab shows: the events, and for one of them its details, its rows, and who is checked in but not listed yet.
function certBoardView_(eventId) {
  const s = certSettings_();
  const v = certTab_(CERT_TAB, CERT_HEAD).getDataRange().getValues(), ck = certValues_('Check-ins');
  const checks = certEventsFromChecks_(ck);
  const by = {}, events = [];
  const add = function (e) { by[e.id] = { id: e.id, name: e.name, date: e.date, checkedIn: e.count || 0, rows: 0, made: 0, left: 0 }; events.push(by[e.id]); };
  checks.forEach(add);
  for (let i = 1; i < v.length; i++) {
    const r = certRowObj_(v[i]);
    if (!r.eventId) continue;
    if (!by[r.eventId]) add({ id: r.eventId, name: r.event, date: r.date && certIsDate_(r.date) ? certDay_(r.date) : '' });
    const e = by[r.eventId];
    e.rows++;
    if (!r.status) e.left++; else if (r.status !== CERT_SKIPPED) e.made++;
  }
  const archived = certArchived_().filter(function (e) { return !by[e.id]; });   // a reopened one has rows again
  archived.forEach(function (e) { add(e); by[e.id].archived = true; });
  events.sort(function (a, b) { return b.date.localeCompare(a.date); });
  const out = { ready: !!(certIdOf_(s['Template document']) && certIdOf_(s['Certificates folder'])), events: events };
  if (!eventId) eventId = (events.filter(function (e) { return !e.archived; })[0] || events[0] || { id: '' }).id;   // the board opens on the newest luncheon
  if (!eventId) return out;
  const rows = certEventRows_(v, eventId), have = {};
  rows.forEach(function (x) { have[String(x.r[CERT_C['Attendee ID']])] = true; });
  out.event = certEventInfo_(eventId, rows, checks.concat(archived));
  out.event.archived = !!(by[eventId] && by[eventId].archived);
  out.people = rows.map(function (x) {
    const r = certRowObj_(x.r), link = String(x.r[CERT_C['PDF']] || '');
    return {
      row: x.i + 1, rowKey: certRowKey_(x.r), name: r.name, email: r.email, emailOk: certEmailOk_(r.email), pdh: isNaN(certHours_(r.pdh)) ? null : certHours_(r.pdh), topic: r.topic,
      note: String(x.r[CERT_C['Note']] || ''), status: r.status, certId: r.id, pdf: /^https:\/\//.test(link) ? link : '', problem: r.status ? '' : certRowProblem_(r),
    };
  });
  out.waiting = certBuildRows_(eventId, ck, certValues_('Attendees')).filter(function (p) { return !have[p.attendeeId]; })
    .map(function (p) { return { name: p.name, email: p.email, note: p.note }; });
  return out;
}

function certBoardPrepare_(b) {
  const id = String(b.eventId || '');
  const rows = certEventRows_(certTab_(CERT_TAB, CERT_HEAD).getDataRange().getValues(), id);
  const was = certEventInfo_(id, rows, certEventsFromChecks_(certValues_('Check-ins')));
  return { message: certPrepare({ eventId: id, eventName: was.name, topic: b.topic, speaker: b.speaker, pdh: b.pdh, date: b.date, location: b.location, was: was }).split('\n\n')[0] };
}

// The name, email, hours and topic typed for one person.
function certPerson_(b) {
  const p = { name: String(b.name || '').trim(), email: String(b.email || '').trim(), topic: String(b.topic || '').trim(), pdh: certHours_(b.pdh) };
  if (!p.name) throw new Error('Enter a name.');
  if (p.email && !certEmailOk_(p.email)) throw new Error('That email address looks wrong.');
  if (!p.topic) throw new Error('Enter the presentation topic. It is printed on the certificate.');
  if (isNaN(p.pdh)) throw new Error(CERT_HOURS_MSG);
  return p;
}

function certBoardSave_(b) {
  const p = certPerson_(b);
  const sh = certTab_(CERT_TAB, CERT_HEAD), v = sh.getDataRange().getValues(), i = certFindRow_(v, b);
  if (String(v[i][CERT_C['Status']] || '').trim()) throw new Error('That certificate is already finished. Choose Make again first.');
  sh.getRange(i + 1, CERT_C['Name'] + 1, 1, 4).setValues([[p.name, p.email, p.pdh, p.topic].map(certText_)]);   // Name, Email, PDH, Topic
  certMarkChecked_(sh, i, v[i]);   // looked at just now
  return { message: 'Saved ' + p.name + '.' };
}

function certBoardAdd_(b) {
  const id = String(b.eventId || ''), v = certTab_(CERT_TAB, CERT_HEAD).getDataRange().getValues(), rows = certEventRows_(v, id);
  // With rows on the tab, the menu no longer adds that event's check-ins by itself, so those come first.
  const old = certArchived_().filter(function (e) { return e.id === id; });
  if (!rows.length && !old.length) throw new Error('List the people checked in first, then add others.');
  const p = certPerson_(b), same = function (x, y) { return String(x).trim().toLowerCase() === y.toLowerCase(); };
  if (rows.some(function (x) { return same(x.r[CERT_C['Name']], p.name) && same(x.r[CERT_C['Email']], p.email); })) return { message: p.name + ' is already on the list.' };
  const ev = certEventInfo_(id, rows, old), presenter = b.kind === 'presenter';
  certAddPresenterRow({
    eventId: id, eventName: ev.name, date: ev.date, location: ev.location, speaker: ev.speaker || (presenter ? p.name : ' '),
    name: p.name, email: p.email, topic: p.topic, pdh: p.pdh,
    note: presenter ? 'Presenter PDH' : 'Walk-in', attendeeId: (presenter ? 'PRES-' : 'WALK-') + Utilities.getUuid().slice(0, 8),
  });
  return { message: 'Added ' + p.name + '.' };
}

function certBoardStatus_(b) {
  const sh = certTab_(CERT_TAB, CERT_HEAD), v = sh.getDataRange().getValues(), i = certFindRow_(v, b);
  const now = String(v[i][CERT_C['Status']] || '').trim(), name = String(v[i][CERT_C['Name']]);
  const from = { skip: now === '', unskip: now === CERT_SKIPPED, redo: now !== '' && now !== CERT_SKIPPED };
  if (!from[b.action]) throw new Error('That person\'s row was changed in the Sheet. Reload the list and try again.');
  sh.getRange(i + 1, CERT_C['Status'] + 1).setValue(b.action === 'skip' ? CERT_SKIPPED : '');
  return { message: b.action === 'skip' ? name + ' will not get a certificate.' : b.action === 'unskip' ? name + ' is back on the list.'
    : name + ' can be edited and made again, with the same certificate number. Delete the earlier Gmail draft if it was not sent.' };
}

// "Looks right": the note asking to check someone (or their missing email) becomes "Checked", kept in the Sheet for the next officer.
const CERT_CHECKED_RE = /(^|, )checked$/i;
function certMarkChecked_(sh, i, r) {
  const note = String(r[CERT_C['Note']] || '').trim();
  if (!CERT_CHECKED_RE.test(note)) sh.getRange(i + 1, CERT_C['Note'] + 1).setValue(/^(Walk-in|Presenter PDH)$/.test(note) ? note + ', checked' : 'Checked');
}
function certBoardApprove_(b) {
  const sh = certTab_(CERT_TAB, CERT_HEAD), v = sh.getDataRange().getValues();
  const rows = (Array.isArray(b.rows) ? b.rows : []).map(function (x) { return certFindRow_(v, x || {}); });   // all found before any is changed
  if (!rows.length) throw new Error('Choose someone first.');
  rows.forEach(function (i) {
    if (!String(v[i][CERT_C['Status']] || '').trim()) certMarkChecked_(sh, i, v[i]);
  });
  return { message: rows.length === 1 ? String(v[rows[0]][CERT_C['Name']]) + ' is marked as checked.' : rows.length + ' people are marked as checked.' };
}

// Makes the next few certificates of the event. The board asks again until none are left, or a batch makes nothing.
function certBoardMake_(b) {
  const s = certSettings_(), id = String(b.eventId || '');
  const tplId = certIdOf_(s['Template document']), rootId = certIdOf_(s['Certificates folder']);
  if (!tplId || !rootId) throw new Error('Certificates are not set up yet. In the Luncheon Registration Sheet, choose APWA PDH > Set up certificates.');
  const sh = certTab_(CERT_TAB, CERT_HEAD), v = sh.getDataRange().getValues();
  const mine = certTodo_(v).filter(function (i) { return String(v[i][CERT_C['Event ID']]) === id; });
  certRefreshBlanks_(sh, v, mine);
  const todo = mine.filter(function (i) { return !certRowProblem_(certRowObj_(v[i])); });
  const ctx = { s: s, tplId: tplId, root: DriveApp.getFolderById(rootId), gsig: todo.length ? certGmailSignature_() : '', drafts: true };
  const t0 = Date.now(), problems = [];
  let made = 0, drafted = 0, done = 0;
  for (let k = 0; k < todo.length && k < CERT_BATCH && Date.now() - t0 < CERT_BATCH_MS; k++) {
    const i = todo[k];
    try {
      const status = certIssue_(sh, i, v[i], ctx);
      done++;
      if (status) made++;
      if (status === 'Gmail draft saved') drafted++;
    } catch (e) {
      const msg = String(e && e.message || e);
      if (/permission|authori[sz]ation/i.test(msg)) throw e;
      problems.push(String(v[i][CERT_C['Name']]) + ': ' + msg);
    }
    SpreadsheetApp.flush();
  }
  return { made: made, drafted: drafted, left: todo.length - done, problems: problems };
}

// ---------- sponsor thank-you emails ----------
// The Sponsors tab of the separate Sponsors List Sheet (filled by the sponsor page through checkin.gs; same ID there): every row with Status Paid and an email gets a
// Gmail draft thank-you (wording on PDH Settings), then Status Thanked and the date. Nothing is sent.
const CERT_SPONSORS_SHEET_ID = '1F3WGE0UQ42WZNVtGKo1Q8JcibOosK-8LZQeV1667zzA';   // the "Sponsors List" Google Sheet
function spThankDrafts() {
  const ui = SpreadsheetApp.getUi();
  let sh;
  try { sh = SpreadsheetApp.openById(certPropSheetId_('SPONSORS_SHEET_ID', CERT_SPONSORS_SHEET_ID)).getSheetByName('Sponsors'); }
  catch (e) { ui.alert('Sponsor thank-yous', 'Cannot open the Sponsors List Sheet (' + (e && e.message || e) + '). Check that this Google account can edit it.', ui.ButtonSet.OK); return; }
  if (!sh) { ui.alert('Sponsor thank-yous', 'The Sponsors List Sheet has no Sponsors tab yet. Run setup in the APWA Check-In project to add it.', ui.ButtonSet.OK); return; }
  const v = sh.getDataRange().getValues(), head = v[0].map(function (h) { return String(h).trim(); });
  const col = function (h) { return head.indexOf(h); };
  const cs = col('Status'), ce = col('Email'), cc = col('Company'), cn = col('Contact'), cl = col('Luncheon'), ct = col('Thanked');
  if (cs < 0 || ce < 0 || cc < 0) { ui.alert('Sponsor thank-yous', 'The Sponsors tab is missing its Status, Email or Company column header.', ui.ButtonSet.OK); return; }
  const plain = function (x) { return String(x == null ? '' : x).replace(/^'/, '').trim(); };
  const paid = [], noMail = [];
  for (let i = 1; i < v.length; i++) {
    if (plain(v[i][cs]) !== 'Paid') continue;
    if (certEmailOk_(v[i][ce])) paid.push(i); else noMail.push(plain(v[i][cc]) || 'Row ' + (i + 1));
  }
  if (!paid.length) {
    ui.alert('Sponsor thank-yous', 'No sponsors marked Paid with an email address.' + (noMail.length ? ' Paid without a usable email: ' + noMail.join(', ') + '.' : '') + ' Set Status to Paid on the Sponsors List Sheet, then run this again.', ui.ButtonSet.OK);
    return;
  }
  if (ui.alert('Draft ' + paid.length + ' sponsor thank-you email' + (paid.length === 1 ? '' : 's') + '?',
    paid.map(function (i) { return '- ' + plain(v[i][cc]); }).join('\n') + '\n\nDrafts are saved in this Google account\'s Gmail. Nothing is sent. Each row is then marked Thanked.', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  const s = certSettings_(), gsig = certGmailSignature_();
  let n = 0;
  paid.forEach(function (i) {
    const lunch = cl >= 0 ? plain(v[i][cl]) : '';
    const map = { CONTACT_FIRST: (cn >= 0 && plain(v[i][cn]).split(/\s+/)[0]) || 'there', COMPANY: plain(v[i][cc]),
      LUNCHEON: lunch ? 'the ' + lunch.replace(/^the\s+/i, '') : 'our monthly luncheon', SIGNER: s['Signed by'], SIGNER_TITLE: s['Signer title'], PROVIDER: s['Provider'] };
    const text = certFill_(s['Sponsor thank-you message'], map);
    const opts = { name: s['Provider'] || 'APWA Northern Branch', htmlBody: certHtml_(text) + (gsig ? '<br><br>' + gsig : '') };
    if (certEmailOk_(s['Reply-to email'])) opts.replyTo = String(s['Reply-to email']).trim();
    GmailApp.createDraft(String(v[i][ce]).trim(), certFill_(s['Sponsor thank-you subject'], map), text + (gsig ? '\n\n' + certPlain_(gsig) : ''), opts);
    sh.getRange(i + 1, cs + 1).setValue('Thanked');
    if (ct >= 0) sh.getRange(i + 1, ct + 1).setValue(new Date());
    n++;
  });
  ui.alert('Sponsor thank-yous', 'Saved ' + n + ' thank-you draft' + (n === 1 ? '' : 's') + ' (open Gmail > Drafts to review and send).' +
    (noMail.length ? '\n\nPaid but no usable email, so no draft: ' + noMail.join(', ') + '.' : ''), ui.ButtonSet.OK);
}

// Rechecks Square right before making certificates: a blank Topic or Speaker on a row not yet issued is filled
// from the event's latest Square Online description (the speaker is often added on the day). Values typed on the
// Certificates tab are never overwritten. Updates v in place; returns how many cells were filled.
function certRefreshBlanks_(sh, v, todo) {
  const blanks = todo.filter(function (i) { return !String(v[i][CERT_C['Topic']] || '').trim() || !String(v[i][CERT_C['Speaker']] || '').trim(); });
  if (!blanks.length) return 0;
  const details = certDetails_();
  let n = 0;
  blanks.forEach(function (i) {
    const d = details[String(v[i][CERT_C['Event ID']])];
    if (!d) return;
    ['Topic', 'Speaker'].forEach(function (col) {
      const val = String(d[col.toLowerCase()] || '').trim();
      if (val && !String(v[i][CERT_C[col]] || '').trim()) { v[i][CERT_C[col]] = val; sh.getRange(i + 1, CERT_C[col] + 1).setValue(val); n++; }
    });
  });
  return n;
}

// The default "send mail as" signature (HTML) of the account running the script.
// null: the Gmail API service is not turned on in Apps Script (Services > Gmail API), or it could not be read.
// '': turned on, but the account has no signature.
function certGmailSignature_() {
  if (typeof Gmail === 'undefined' || !Gmail.Users || !Gmail.Users.Settings) return null;
  try {
    const list = Gmail.Users.Settings.SendAs.list('me').sendAs || [];
    const me = list.filter(function (a) { return a.isDefault; })[0] || list.filter(function (a) { return a.isPrimary; })[0] || list[0];
    return me && me.signature ? String(me.signature) : '';
  } catch (e) { return null; }
}

// A rough plain-text version of an HTML signature, for the plain part of the email.
function certPlain_(html) {
  return String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p|li|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n').trim();
}

function certHtml_(text) {
  return String(text).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }).replace(/\n/g, '<br>');
}

function certEventFolder_(root, row) {
  const name = certDay_(row.date) + ' ' + (row.event || 'Event');
  const it = root.getFoldersByName(name);
  return it.hasNext() ? it.next() : root.createFolder(name);
}

function certPdfName_(row) {
  return ('PDH Certificate - ' + row.name + ' - ' + (row.date ? certDay_(row.date) : '') + ' - ' + (row.id || '')).replace(/[\\/:*?"<>|]/g, '') + '.pdf';
}

// Copies the template, fills the placeholders, saves a PDF in the folder and bins the copy.
function certPdf_(tplId, folder, row, map) {
  const copy = DriveApp.getFileById(tplId).makeCopy('temp certificate ' + (row.id || ''), folder);
  try {
    const doc = DocumentApp.openById(copy.getId());
    [doc.getBody(), doc.getHeader(), doc.getFooter()].forEach(function (sec) {
      if (!sec) return;
      Object.keys(map).forEach(function (k) { certReplace_(sec, '\\{\\{' + k + '\\}\\}', String(map[k])); });
    });
    doc.saveAndClose();
    return folder.createFile(copy.getAs(MimeType.PDF).setName(certPdfName_(row)));
  } finally {
    copy.setTrashed(true);
  }
}

// replaceText keeps the template's styling, but may treat $ and \ in the new text specially (Java replacement rules), so text with them
// (for example "$5M bond program") is put in place character for character instead.
function certReplace_(sec, pattern, value) {
  if (!/[$\\]/.test(value)) { sec.replaceText(pattern, value); return; }
  for (let n = 0, r = sec.findText(pattern); r && n < 100; n++, r = sec.findText(pattern)) {
    const t = r.getElement().asText(), s = r.getStartOffset();
    t.insertText(r.getEndOffsetInclusive() + 1, value);
    t.deleteText(s, r.getEndOffsetInclusive());
  }
}

// ---------- Sample ----------

function certSample() {
  const ui = SpreadsheetApp.getUi();
  const s = certSettings_();
  const tplId = certIdOf_(s['Template document']), rootId = certIdOf_(s['Certificates folder']);
  if (!tplId || !rootId) { ui.alert('Run APWA PDH > Set up certificates first.'); return; }
  const row = { id: 'NN-SAMPLE', name: 'Alex Sample', event: 'Sample Luncheon', date: new Date(), pdh: s['Default PDH'] || 1,
    topic: 'Sample Presentation Title', speaker: 'Pat Speaker, PE', location: s['Default location'] || '' };
  const pdf = certPdf_(tplId, DriveApp.getFolderById(rootId), row, certMap_(row, s));
  ui.showModalDialog(HtmlService.createHtmlOutput('<p style="font-family:Arial">Sample saved in the certificates folder.</p>' +
    '<p style="font-family:Arial"><a href="' + pdf.getUrl() + '" target="_blank">Open the sample PDF</a></p>' +
    '<p style="font-family:Arial;color:#5A6882">If it spills onto a second page, make the text smaller or the spacing tighter in the template Doc.</p>')
    .setWidth(400).setHeight(170), 'Sample certificate');
}
