// APWA Northern Nevada Branch: monthly newsletter, built as a Gmail draft to the whole listserv.
//
// Install (once): open the APWA Members Google Sheet > Extensions > Apps Script (the "Newsletter" project), add a file named newsletter.gs,
// paste this file, save, and reload the Sheet. An "APWA Newsletter" menu appears. Then Services (+) > Gmail API > Add:
// needed for lists over 50 (Apps Script's own limit per message), and adds this account's Gmail signature.
//
// Each month: type the chair's note on the Newsletter tab, then APWA Newsletter > Build newsletter draft. The draft is
// addressed to this account with every address on the Members tab in Bcc, and is never sent: open Gmail > Drafts,
// read it, and click Send. It contains:
//   - the chair's note (Newsletter tab)
//   - the next luncheon: name, date, place, topic, speaker and the Register button (cards site events.json and
//     event-details.json, which come from Square Online)
//   - job openings added to the jobs board since the last newsletter (jobs board docs/jobs.json)
//   - thanks to the last luncheon's sponsors (Paid or Thanked on the Sponsors List Sheet)
//   - a Leave the listserv link (the cards site join page)

const NL_TAB = 'Newsletter';
const NL_CARDS = 'https://awpann-chair.github.io/northern-cards/';
const NL_JOBS_PAGE = 'https://awpann-chair.github.io/apwa-nn-jobs-board/';
const NL_JOBS_JSON = NL_JOBS_PAGE + 'jobs.json';
const NL_SPONSORS_SHEET_ID = '1F3WGE0UQ42WZNVtGKo1Q8JcibOosK-8LZQeV1667zzA';   // the "Sponsors List" Google Sheet (same ID as checkin.gs)
const NL_TZ = 'America/Los_Angeles';
const NL_GMAIL_LIMIT = 500, NL_WARN_AT = 450;   // a regular Gmail account may email about 500 recipients a day
const NL_MAX_JOBS = 12, NL_REBUILD_DAYS = 14;
// Apps Script's GmailApp allows at most 50 recipients on one message, so bigger lists go through the Gmail API
// service (Services + > Gmail API), which saves the draft with the full Bcc line; Gmail's own ~500 limit applies on Send.
const NL_GMAILAPP_MAX = 50;
const NL_FROM_NAME = 'APWA Northern Nevada Branch';
const NL_DEFAULTS = [
  ['Subject', 'APWA Northern Nevada Branch news: {{MONTH}}'],
  ["Chair's note", ''],
  ['Include jobs', 'Yes'],
];

function onOpen() {
  SpreadsheetApp.getUi().createMenu('APWA Newsletter')
    .addItem('Build newsletter draft', 'nlBuildDraft')
    .addItem('Set up the Newsletter tab', 'nlSetup')
    .addToUi();
}

function nlToday_() { return new Date(); }
function nlEsc_(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
function nlPlain_(s) { return String(s == null ? '' : s).replace(/^'/, '').replace(/\s+/g, ' ').trim(); }
function nlDay_(d) { return Utilities.formatDate(d, NL_TZ, 'yyyy-MM-dd'); }

function nlSetup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(NL_TAB);
  if (!sh) { sh = ss.insertSheet(NL_TAB); sh.appendRow(['Setting', 'Value']); }
  const have = {};
  sh.getDataRange().getValues().forEach(function (r) { have[String(r[0]).trim()] = true; });
  NL_DEFAULTS.forEach(function (d) { if (!have[d[0]]) sh.appendRow(d); });
  return sh;
}
function nlSettings_() {
  const out = {};
  nlSetup().getDataRange().getValues().forEach(function (r) { if (r[0]) out[String(r[0]).trim()] = r[1]; });
  return out;
}

function nlJson_(url) {
  try {
    const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    return r.getResponseCode() === 200 ? JSON.parse(r.getContentText()) : null;
  } catch (e) { return null; }
}

// Every valid address on the Members tab, lower-case, once each.
function nlMembers_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Members');
  if (!sh) return [];
  const v = sh.getDataRange().getValues();
  let c = v[0].map(function (h) { return String(h).toLowerCase(); }).findIndex(function (h) { return h.indexOf('mail') >= 0; });
  if (c < 0) c = 1;
  const seen = {}, out = [];
  for (let i = 1; i < v.length; i++) {
    const e = String(v[i][c] || '').trim().toLowerCase();
    if (/^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]{2,}$/.test(e) && !seen[e]) { seen[e] = true; out.push(e); }
  }
  return out;
}

// Company names of the Paid or Thanked sponsors of one luncheon (Sponsors List Sheet).
function nlSponsors_(eventId) {
  try {
    const sh = SpreadsheetApp.openById(NL_SPONSORS_SHEET_ID).getSheetByName('Sponsors');
    if (!sh || !eventId) return [];
    const v = sh.getDataRange().getValues(), h = v[0].map(function (x) { return String(x).trim(); });
    const ce = h.indexOf('Event ID'), cs = h.indexOf('Status'), cc = h.indexOf('Company');
    const out = [];
    for (let i = 1; i < v.length; i++) {
      const st = String(v[i][cs]).trim();
      if (String(v[i][ce]).trim() === eventId && (st === 'Paid' || st === 'Thanked')) {
        const co = nlPlain_(v[i][cc]);
        if (co && out.indexOf(co) < 0) out.push(co);
      }
    }
    return out;
  } catch (e) { return []; }
}

// Which job IDs count as already announced. A rebuild soon after the last newsletter compares with the one before it,
// so deleting a draft and building it again keeps the same jobs.
function nlJobBase_(now) {
  const p = PropertiesService.getScriptProperties();
  const built = Number(p.getProperty('NL_BUILT') || 0);
  const rebuild = built && now.getTime() - built < NL_REBUILD_DAYS * 86400000;
  const base = String(p.getProperty(rebuild ? 'NL_SEEN_PREV' : 'NL_SEEN') || '');
  return { rebuild: !!rebuild, seen: base ? base.split(',') : [] };
}
function nlJobsDone_(now, ids, rebuild) {
  const p = PropertiesService.getScriptProperties();
  if (!rebuild) {
    p.setProperty('NL_SEEN_PREV', String(p.getProperty('NL_SEEN') || ''));
    p.setProperty('NL_BUILT', String(now.getTime()));
  }
  p.setProperty('NL_SEEN', ids.join(','));
}

// Collects everything the newsletter shows. Pure apart from the fetches; tested offline.
function nlGather_(now, s) {
  const today = nlDay_(now);
  const events = nlJson_(NL_CARDS + 'events.json') || [];
  const details = nlJson_(NL_CARDS + 'event-details.json') || [];
  const byId = {};
  details.forEach(function (d) { if (d && d.id) byId[d.id] = d; });
  const next = events.filter(function (e) { return e && e.start && new Date(e.start) > now; })
    .sort(function (a, b) { return String(a.start).localeCompare(String(b.start)); })[0] || null;
  const last = details.filter(function (d) { return d && d.date && d.date < today; })
    .sort(function (a, b) { return b.date.localeCompare(a.date); })[0] || null;
  let jobs = null, jobIds = [], base = { rebuild: false, seen: [] };
  if (!/^\s*(no|n|false|off)\s*$/i.test(String(s['Include jobs']))) {
    const all = nlJson_(NL_JOBS_JSON);
    if (Array.isArray(all)) {
      base = nlJobBase_(now);
      jobIds = all.map(function (j) { return String(j.id || j.url || ''); }).filter(Boolean);
      jobs = all.filter(function (j) { return base.seen.indexOf(String(j.id || j.url || '')) < 0; });
    }
  }
  return {
    month: Utilities.formatDate(now, NL_TZ, 'MMMM yyyy'),
    note: String(s["Chair's note"] || '').trim(),
    next: next ? { name: nlPlain_(next.name), when: nlPlain_(next.when), where: nlPlain_(next.where), url: /^https:\/\//.test(next.url) ? next.url : NL_CARDS + 'register/',
      topic: nlPlain_((byId[next.id] || {}).topic), speaker: nlPlain_((byId[next.id] || {}).speaker) } : null,
    last: last ? { name: nlPlain_(last.name), sponsors: nlSponsors_(last.id) } : null,
    jobs: jobs, jobIds: jobIds, rebuild: base.rebuild,
  };
}

// The email itself: { subject, text, html }.
function nlCompose_(d, s) {
  const T = [], H = [];
  const h2 = function (t) { T.push('', t.toUpperCase(), ''); H.push('<h2 style="font-size:18px;color:#1B3A6B;margin:26px 0 8px;border-bottom:2px solid #0E8FB0;padding-bottom:4px">' + nlEsc_(t) + '</h2>'); };
  const p = function (t, html) { T.push(t); H.push('<p style="margin:0 0 10px;line-height:1.5">' + (html || nlEsc_(t).replace(/\n/g, '<br>')) + '</p>'); };
  const a = function (url, label) { return '<a href="' + nlEsc_(url) + '" style="color:#1B3A6B;font-weight:bold">' + nlEsc_(label) + '</a>'; };
  if (d.note) p(d.note);
  if (d.next) {
    h2('Next luncheon');
    p(d.next.name, '<strong style="font-size:16px">' + nlEsc_(d.next.name) + '</strong>');
    p([d.next.when, d.next.where].filter(Boolean).join(' · '));
    if (d.next.topic) p('Topic: ' + d.next.topic, '<strong>Topic:</strong> ' + nlEsc_(d.next.topic));
    if (d.next.speaker) p('Speaker: ' + d.next.speaker, '<strong>Speaker:</strong> ' + nlEsc_(d.next.speaker));
    T.push('Register: ' + d.next.url);
    H.push('<p style="margin:14px 0"><a href="' + nlEsc_(d.next.url) + '" style="background:#1B3A6B;color:#fff;text-decoration:none;font-weight:bold;padding:10px 18px;border-radius:6px;display:inline-block">Register</a></p>');
  }
  if (d.jobs) {
    h2('Job openings');
    if (!d.jobs.length) p('No new postings since the last newsletter. See all current openings: ' + NL_JOBS_PAGE, 'No new postings since the last newsletter. ' + a(NL_JOBS_PAGE, 'See all current openings'));
    else {
      d.jobs.slice(0, NL_MAX_JOBS).forEach(function (j) {
        const meta = [nlPlain_(j.agency), nlPlain_(j.location), j.closes ? (/^closes/i.test(nlPlain_(j.closes)) ? nlPlain_(j.closes) : 'Closes: ' + nlPlain_(j.closes)) : ''].filter(Boolean).join(' · ');
        const url = /^https?:\/\//.test(j.url) ? j.url : NL_JOBS_PAGE;
        T.push('- ' + nlPlain_(j.title) + ' (' + meta + ') ' + url);
        H.push('<p style="margin:0 0 8px;line-height:1.4">' + a(url, nlPlain_(j.title)) + '<br><span style="color:#5A6882;font-size:13px">' + nlEsc_(meta) + '</span></p>');
      });
      p((d.jobs.length > NL_MAX_JOBS ? (d.jobs.length - NL_MAX_JOBS) + ' more new postings, and all current openings: ' : 'All current openings: ') + NL_JOBS_PAGE,
        a(NL_JOBS_PAGE, d.jobs.length > NL_MAX_JOBS ? (d.jobs.length - NL_MAX_JOBS) + ' more new postings on the jobs board' : 'All current openings on the jobs board'));
    }
  }
  if (d.last && d.last.sponsors.length) {
    h2('Thank you, sponsors');
    p('Thank you to our ' + d.last.name + ' sponsors: ' + d.last.sponsors.join(', ') + '.');
  }
  const leave = NL_CARDS + 'join/?leave', sponsor = NL_CARDS + 'sponsor/';
  T.push('', '--', 'Interested in sponsoring a luncheon? ' + sponsor, 'You are getting this as a member of the APWA Northern Nevada Branch listserv. To stop: ' + leave);
  H.push('<p style="margin:28px 0 0;font-size:12px;color:#5A6882;border-top:1px solid #D5DCE8;padding-top:10px">Interested in sponsoring a luncheon? ' + a(sponsor, 'Tell us here') + '.<br>' +
    'You are getting this as a member of the APWA Northern Nevada Branch listserv. ' + a(leave, 'Leave the listserv') + '.</p>');
  return {
    subject: String(s.Subject || NL_DEFAULTS[0][1]).replace(/\{\{MONTH\}\}/g, d.month),
    text: T.join('\n').replace(/^\n+/, ''),
    html: '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#14233F;max-width:640px">' + H.join('') + '</div>',
  };
}

function nlGmailSignature_() {
  if (typeof Gmail === 'undefined' || !Gmail.Users || !Gmail.Users.Settings) return '';
  try {
    const list = Gmail.Users.Settings.SendAs.list('me').sendAs || [];
    const me = list.filter(function (x) { return x.isDefault; })[0] || list[0];
    return me && me.signature ? String(me.signature) : '';
  } catch (e) { return ''; }
}

function nlGmailApi_() { return typeof Gmail !== 'undefined' && !!(Gmail.Users && Gmail.Users.Drafts && Gmail.Users.Drafts.create); }

// The draft as a MIME message (text and HTML parts, UTF-8), for the Gmail API. Bcc is folded one address per line.
function nlMime_(me, bcc, subject, text, html) {
  const b64 = function (s) { return Utilities.base64Encode(s, Utilities.Charset.UTF_8); };
  const wrap = function (s) { return s.replace(/.{1,76}/g, '$&\r\n'); };
  const enc = function (s) { return '=?UTF-8?B?' + b64(s) + '?='; };
  const bd = 'nl-' + Utilities.getUuid().replace(/-/g, '');
  return ['From: ' + enc(NL_FROM_NAME) + ' <' + me + '>', 'To: ' + me, 'Bcc: ' + bcc.join(',\r\n '), 'Subject: ' + enc(subject),
    'MIME-Version: 1.0', 'Content-Type: multipart/alternative; boundary="' + bd + '"', '',
    '--' + bd, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(text)),
    '--' + bd, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(html)),
    '--' + bd + '--', ''].join('\r\n');
}

function nlBuildDraft() {
  const ui = SpreadsheetApp.getUi();
  const members = nlMembers_();
  if (!members.length) { ui.alert('Newsletter', 'No member email addresses found on the Members tab (column "E-mail Address").', ui.ButtonSet.OK); return; }
  const now = nlToday_(), s = nlSettings_();
  const d = nlGather_(now, s), m = nlCompose_(d, s);
  const parts = [d.note ? "chair's note" : "no chair's note (type one on the Newsletter tab)", d.next ? 'next luncheon: ' + d.next.name : 'no upcoming luncheon found',
    d.jobs ? d.jobs.length + ' new job posting' + (d.jobs.length === 1 ? '' : 's') : 'jobs left out', d.last && d.last.sponsors.length ? 'sponsor thanks' : 'no sponsors to thank'];
  const warn = members.length >= NL_WARN_AT ? '\n\nWarning: ' + members.length + ' members is close to Gmail\'s limit of about ' + NL_GMAIL_LIMIT + ' recipients a day. Send it in two batches (split the Bcc list) or use List Sender.' : '';
  if (ui.alert('Build the ' + d.month + ' newsletter draft?', 'To this account, with ' + members.length + ' members in Bcc. Includes: ' + parts.join('; ') + '.' + warn +
    '\n\nThe draft is saved in Gmail > Drafts. Nothing is sent.', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  const me = Session.getEffectiveUser().getEmail() || 'APWANN.Chair@gmail.com';
  const big = members.length > NL_GMAILAPP_MAX;
  if (big && !nlGmailApi_()) {
    ui.alert('Newsletter: one more setup step', 'Apps Script can only put ' + NL_GMAILAPP_MAX + ' recipients on a message by itself, and the list has ' + members.length + '. ' +
      'Turn on the Gmail API service once: Extensions > Apps Script > Services (+) > Gmail API > Add, then save. Then build the newsletter again.', ui.ButtonSet.OK);
    return;
  }
  const sig = nlGmailSignature_();
  const text = m.text + (sig ? '\n\n' + sig.replace(/<[^>]+>/g, '') : ''), html = m.html + (sig ? '<br>' + sig : '');
  if (big) Gmail.Users.Drafts.create({ message: { raw: Utilities.base64EncodeWebSafe(nlMime_(me, members, m.subject, text, html), Utilities.Charset.UTF_8) } }, 'me');
  else GmailApp.createDraft(me, m.subject, text, { bcc: members.join(','), name: NL_FROM_NAME, htmlBody: html });
  if (d.jobs) nlJobsDone_(now, d.jobIds, d.rebuild);
  const sh = nlSetup(), v = sh.getDataRange().getValues();
  let row = v.findIndex(function (r) { return String(r[0]).trim() === 'Last built'; });
  if (row < 0) { sh.appendRow(['Last built', now]); } else sh.getRange(row + 1, 2).setValue(now);
  ui.alert('Newsletter', 'Saved the ' + d.month + ' newsletter as a Gmail draft (Gmail > Drafts). Check it, then click Send.', ui.ButtonSet.OK);
}
