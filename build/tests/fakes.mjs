import { createHash } from 'node:crypto';
// Fake Google Apps Script services, just enough to run checkin.gs and certificates.gs offline.
// loadGs(['checkin.gs', ...]) runs the files in one shared scope, the way Apps Script does.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const BUILD = path.resolve(import.meta.dirname, '..');

export class FakeSheet {
  constructor(name, rows = []) { this.name = name; this.rows = rows.map(r => r.slice()); this.frozen = 0; }
  getName() { return this.name; }
  setName(n) { this.name = n; return this; }
  getLastRow() { return this.rows.length; }
  getLastColumn() { return this.rows.reduce((m, r) => Math.max(m, r.length), 0); }
  getDataRange() { return this.getRange(1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn())); }
  getRange(r, c, nr = 1, nc = 1) { return new FakeRange(this, r, c, nr, nc); }
  appendRow(row) { this.rows.push(Array.from(row)); return this; }
  insertRowBefore(n) { this.rows.splice(n - 1, 0, []); return this; }
  deleteRow(n) { this.rows.splice(n - 1, 1); return this; }
  setFrozenRows(n) { this.frozen = n; return this; }
  getFilter() { return this.filter || null; }
  autoResizeColumns() { return this; }
  clearContents() { this.rows = []; return this; }
  cell(r, c) { return (this.rows[r - 1] || [])[c - 1] ?? ''; }
}
class FakeRange {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push(this.sh.cell(this.r + i, this.c + j)); out.push(row); }
    return out;
  }
  getValue() { return this.sh.cell(this.r, this.c); }
  setValues(v) {
    if (v.length !== this.nr || v.some(row => row.length !== this.nc)) throw new Error('setValues: size mismatch ' + v.length + 'x' + (v[0] || []).length + ' vs ' + this.nr + 'x' + this.nc);
    for (let i = 0; i < this.nr; i++) {
      const rr = this.r - 1 + i;
      while (this.sh.rows.length <= rr) this.sh.rows.push([]);
      const row = this.sh.rows[rr];
      for (let j = 0; j < this.nc; j++) { while (row.length < this.c - 1 + j) row.push(''); row[this.c - 1 + j] = v[i][j]; }
    }
    return this;
  }
  setValue(x) { return this.setValues([[x]]); }
  setFormula(f) { return this.setValues([[f]]); }
  setFontWeight() { return this; }
  createFilter() { this.sh.filter = {}; return this.sh.filter; }
  clearContent() { return this.setValues(Array.from({ length: this.nr }, () => Array(this.nc).fill(''))); }
  setNumberFormat() { return this; }
  setWrap() { return this; }
}
export class FakeSpreadsheet {
  constructor(tabs = {}) { this.sheets = Object.entries(tabs).map(([n, rows]) => new FakeSheet(n, rows)); }
  getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; }
  getSheets() { return this.sheets.slice(); }
  insertSheet(n) { const s = new FakeSheet(n); this.sheets.push(s); return s; }
  getId() { return 'sheet-id'; }
}

// Drive / Docs / Gmail fakes record what the script did.
export function makeServices(ss, opts = {}) {
  const log = { files: [], drafts: [], draftUpdates: [], trashed: [], alerts: [], folders: [], docs: [], sent: [] };
  const draftsById = {};
  let n = 0;
  const blob = (name, data, type = '') => ({ name, data, type, setName(x) { this.name = x; return this; }, getName() { return this.name; }, getBytes() { return data; }, getDataAsString() { return data; }, getContentType() { return this.type; }, getAs(t) { return blob(name, 'PDF of ' + data, t); } });
  const file = (name, extra = {}) => {
    const id = 'file' + (++n) + 'xxxxxxxxxxxxxxxxxxxxxxxxxxxx';
    const f = {
      id, name, trashed: false, ...extra,
      getId: () => id, getName: () => f.name, isTrashed: () => f.trashed, getUrl: () => 'https://drive.google.com/file/d/' + id + '/view',
      setTrashed(t) { f.trashed = t; if (t) log.trashed.push(f.name); return f; },
      getBlob: () => blob(f.name, f.data),
      setName(x) { f.name = x; return f; }, getAs: () => blob(f.name + '.pdf', 'PDF of ' + f.text()),
      makeCopy(nm, folder) { const c = file(nm, { text: f.text }); docsById[c.id] = new FakeDoc(docsById[id].text); c.text = () => docsById[c.id].text; files[c.id] = c; return c; },
      moveTo() { return f; },
      text: () => '',
    };
    return f;
  };
  const files = {};
  const books = {};
  const docsById = {};
  class FakeDoc {
    constructor(text) { this.text = text; }
    getBody() {
      const d = this;
      return {
        replaceText(pat, rep) { d.text = d.text.replace(new RegExp(pat, 'g'), rep); },   // like Docs, $ is not literal here
        findText(pat) {
          const m = new RegExp(pat).exec(d.text);
          if (!m) return null;
          const text = {
            insertText(at, s) { d.text = d.text.slice(0, at) + s + d.text.slice(at); },
            deleteText(a, b) { d.text = d.text.slice(0, a) + d.text.slice(b + 1); },
          };
          return { getElement: () => ({ asText: () => text }), getStartOffset: () => m.index, getEndOffsetInclusive: () => m.index + m[0].length - 1 };
        },
      };
    }
    getHeader() { return null; }
    getFooter() { return null; }
    saveAndClose() {}
  }
  const folder = (name) => {
    const id = 'folder' + (++n) + 'xxxxxxxxxxxxxxxxxxxxxxxxxx';
    const fo = {
      id, name, sub: [], trashed: false, isTrashed: () => fo.trashed, getId: () => id, getName: () => name, getUrl: () => 'https://drive.google.com/drive/folders/' + id,
      createFile(b) { const f = file(b.getName(), { data: b.data }); log.files.push({ folder: name, name: f.name, data: b.data }); files[f.id] = f; return f; },
      files: [],
      getFiles() { let i = 0; return { hasNext: () => i < fo.files.length, next: () => fo.files[i++] }; },
      getFilesByName(nm) { const hit = fo.files.filter(f => f.getName() === nm); let i = 0; return { hasNext: () => i < hit.length, next: () => hit[i++] }; },
      getFolders() { let i = 0; return { hasNext: () => i < fo.sub.length, next: () => fo.sub[i++] }; },
      getFoldersByName(nm) { const hit = fo.sub.filter(s => s.name === nm); let i = 0; return { hasNext: () => i < hit.length, next: () => hit[i++] }; },
      createFolder(nm) { const s = folder(nm); fo.sub.push(s); log.folders.push(nm); return s; },
    };
    folders[id] = fo;
    return fo;
  };
  const folders = {};
  const tpl = file('template');
  docsById[tpl.id] = new FakeDoc(opts.templateText || 'CERT {{NAME}} | {{EVENT}} | {{TOPIC}} | {{PRESENTED_BY}} | {{DATE}} | {{LOCATION}} | {{PDH}} | {{CERT_ID}} | {{SIGNER}}');
  files[tpl.id] = tpl;
  const root = folder('APWA PDH Certificates');
  const myDrive = folder('My Drive');
  const checkIn = folder('Square Check-In List');
  if (!opts.sheetNotInDrive) files['sheet-id'] = { getId: () => 'sheet-id', getParents: () => { let i = 0; return { hasNext: () => i < 1, next: () => (i++, checkIn) }; } };
  const ui = {
    alerts: log.alerts,
    Button: { YES: 'YES', NO: 'NO', OK: 'OK' }, ButtonSet: { YES_NO: 'YES_NO', OK: 'OK', OK_CANCEL: 'OK_CANCEL' },
    alert(...a) { log.alerts.push(a.filter(x => typeof x === 'string').join(' | ')); return opts.answer || 'YES'; },
    prompt(...a) { log.prompts = a; return { getSelectedButton: () => opts.promptButton || 'OK', getResponseText: () => opts.reply || '1' }; },
    showModalDialog(h, t) { log.dialog = { html: h.html, title: t }; },
    createMenu() { const m = { addItem: () => m, addSeparator: () => m, addToUi: () => { log.menu = true; } }; return m; },
  };
  const g = {
    SpreadsheetApp: { openById: id => books[id] || (opts.byId && opts.byId[id]) || ss,
      create: nm => {   // a new Sheet lands in My Drive until moved
        const f = file(nm); files[f.id] = f;
        const b = new FakeSpreadsheet({ Sheet1: [] }); b.name = nm; b.getId = () => f.id; b.getUrl = f.getUrl; books[f.id] = b;
        f.moveTo = fo => { fo.files.push(f); return f; };
        return b;
      }, getActiveSpreadsheet: () => ss, getUi: () => ui, flush() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (opts.props || {})[k] || null, setProperty: (k, v) => { (opts.props = opts.props || {})[k] = v; },
      getKeys: () => Object.keys(opts.props || {}), deleteProperty: k => { delete (opts.props || {})[k]; } }) },
    MailApp: { sendEmail: m => { log.sent.push(m); }, getRemainingDailyQuota: () => 100 },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: { createTextOutput: s => ({ s, setMimeType() { return this; } }), MimeType: { JSON: 'json' } },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, s) => Array.from(createHash(alg).update(String(s), 'utf8').digest()).map(b => (b > 127 ? b - 256 : b)),   // signed bytes, like Apps Script
      formatDate(d, tz, f) {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'long', day: 'numeric', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]));
        const mm = String(new Date(Date.parse(p.month + ' 1, 2000')).getMonth() + 1).padStart(2, '0');
        return f.replace('yyyy', p.year).replace('MMMM', p.month).replace('MM', mm).replace('dd', p.day.padStart(2, '0')).replace(/\bd\b/, p.day);
      },
      base64Decode: s => Buffer.from(s, 'base64'),
      base64Encode: s => (typeof s === 'string' ? Buffer.from(s, 'utf8') : Buffer.from(s)).toString('base64'),
      base64EncodeWebSafe: s => Buffer.from(String(s), 'utf8').toString('base64url'),
      getUuid: () => '1234-5678',
      newBlob: (data, type, name) => blob(name, data, type),
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      getUuid: () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, () => Math.floor(Math.random() * 16).toString(16)),
    },
    DriveApp: {
      getFileById: id => { if (!files[id]) throw new Error('no file ' + id); return files[id]; },
      getFolderById: id => { if (!folders[id]) throw new Error('no folder ' + id); return folders[id]; },
      createFolder: nm => myDrive.createFolder(nm),
      getRootFolder: () => myDrive,
    },
    DocumentApp: {
      HorizontalAlignment: { CENTER: 'center' },
      PositionedLayout: { ABOVE_TEXT: 'ABOVE_TEXT', BREAK_BOTH: 'BREAK_BOTH', BREAK_LEFT: 'BREAK_LEFT', BREAK_RIGHT: 'BREAK_RIGHT', WRAP_TEXT: 'WRAP_TEXT' },   // the real enum: there is no BEHIND_TEXT
      Attribute: { FONT_SIZE: 'FONT_SIZE' },
      openById: id => docsById[id],
      create: nm => {
        const f = file(nm); docsById[f.id] = new FakeDoc(''); files[f.id] = f;
        const doc = { name: nm, paras: [], page: {} };
        log.docs.push(doc);
        const para = text => {
          const p = { text, images: [], positioned: [], size: null, attrs: {}, calls: {} };
          const chain = new Proxy({}, { get: (t, k) => k === 'addPositionedImage' ? (blob => { const img = { blob, layout: null, at: null, size: null, setLayout(l) { if (!['ABOVE_TEXT', 'BREAK_BOTH', 'BREAK_LEFT', 'BREAK_RIGHT', 'WRAP_TEXT'].includes(l)) throw new Error('Invalid argument: layout'); this.layout = l; return this; }, setLeftOffset(x) { this.at = [x, (this.at || [0, 0])[1]]; return this; }, setTopOffset(y) { this.at = [(this.at || [0, 0])[0], y]; return this; }, setWidth(w) { this.size = [w, (this.size || [0, 0])[1]]; return this; }, setHeight(h) { this.size = [(this.size || [0, 0])[0], h]; return this; } }; p.positioned.push(img); return img; })
            : k === 'setAttributes' ? (a => { Object.assign(p.attrs, a); return chain; })
            : k === 'appendInlineImage' ? (blob => { const img = { blob, w: 1704, h: 653, getWidth() { return this.w; }, getHeight() { return this.h; }, setWidth(v) { this.w = v; return this; }, setHeight(v) { this.h = v; return this; } }; p.images.push(img); return img; })
            : k === 'editAsText' ? (() => ({ setFontFamily() { return this; }, setFontSize(n) { p.size = n; return this; }, setForegroundColor() { return this; }, setBold() { return this; } }))
            : (v => { p.calls[k] = v; return chain; }) });
          doc.paras.push(p);
          return chain;
        };
        const first = para('');
        const body = new Proxy({}, { get: (t, k) => k === 'getParagraphs' ? () => [first] : k === 'appendParagraph' ? para : (v => { doc.page[k] = v; return body; }) });
        return { getId: () => f.id, getBody: () => body, saveAndClose() {} };
      },
    },
    GmailApp: {
      createDraft(to, subject, body, o) {
        const entry = { to, subject, body, o };
        log.drafts.push(entry);
        const id = 'd' + log.drafts.length;
        const draft = {
          getId: () => id,
          update(uTo, uSubject, uBody, uO) {
            entry.to = uTo; entry.subject = uSubject; entry.body = uBody; entry.o = uO;
            log.draftUpdates.push({ id, to: uTo, subject: uSubject, body: uBody, o: uO });
            return draft;
          },
        };
        draftsById[id] = draft;
        return draft;
      },
      getDraft(id) { return draftsById[id] || null; },
      getDrafts() { log.gmailDraftsChecked = (log.gmailDraftsChecked || 0) + 1; return Object.values(draftsById); },
      getAliases() { log.gmailAliasesChecked = (log.gmailAliasesChecked || 0) + 1; return []; },
      sendEmail(...a) { log.sent.push(a); },
    },
    MimeType: { PDF: 'application/pdf' },
    ...(opts.gmailSendAs !== undefined ? { Gmail: { Users: { Settings: { SendAs: { list: me => { if (opts.gmailSendAs === 'fail') throw new Error('no access'); return { sendAs: opts.gmailSendAs }; } } } } } } : {}),
    UrlFetchApp: {
      fetch(url, o) {
        // Cloudflare Turnstile siteverify: opts.turnstile 'ok' (default) | 'bad' | 'down' (no answer) | 'http500'; log.siteverify keeps what was posted.
        if (/challenges\.cloudflare\.com\/turnstile\/v0\/siteverify$/.test(url)) {
          (log.siteverify = log.siteverify || []).push({ url, method: o && o.method, payload: o && o.payload });
          if (opts.turnstile === 'down') throw new Error('network');
          if (opts.turnstile === 'http500') return { getResponseCode: () => 500, getContentText: () => 'error' };
          return { getResponseCode: () => 200, getContentText: () => JSON.stringify(opts.turnstile === 'bad' ? { success: false, 'error-codes': ['invalid-input-response'] } : { success: true }) };
        }
        log.fetched = url;
        if (opts.details === 'fail') throw new Error('network');
        const ok = opts.details !== undefined;
        if (/logo\.png$/.test(url)) return { getResponseCode: () => 200, getBlob: () => blob('logo.png', 'LOGO') };
        if (/certificate-border\.png$/.test(url)) return { getResponseCode: () => 200, getBlob: () => blob('border.png', 'BORDER') };
        return { getResponseCode: () => (ok ? 200 : 404), getContentText: () => JSON.stringify(opts.details || []) };
      },
    },
    HtmlService: { createHtmlOutput: html => ({ html, setWidth() { return this; }, setHeight() { return this; } }) },
    Session: { getScriptTimeZone: () => 'America/Los_Angeles' },
    Logger: { log: (...a) => { (log.logs = log.logs || []).push(a.join(' ')); } },
    console,
  };
  const addFile = (fo, name, data) => { const f = file(name, { data }); fo.files.push(f); files[f.id] = f; return f; };
  return { g, log, books, tpl, root, files, folders, addFile, checkIn, myDrive };
}

export function loadGs(names, globals) {
  const ctx = vm.createContext({ ...globals });
  for (const nm of names) vm.runInContext(fs.readFileSync(path.join(BUILD, nm), 'utf8'), ctx, { filename: nm });
  return ctx;
}

// The string value of a top-level const in a .gs file (e.g. a Sheet ID), for tests that route openById by ID.
export function gsConst(name, key) {
  const m = fs.readFileSync(path.join(BUILD, name), 'utf8').match(new RegExp('^const ' + key + " = '([^']*)'", 'm'));
  if (!m) throw new Error(key + ' not found in ' + name);
  return m[1];
}
