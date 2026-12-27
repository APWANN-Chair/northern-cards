// APWA Northern Branch - board meeting agendas
//
// Goes in the APWA Check-In project, in a file named Agenda, next to CheckIn.gs (the automatic deploy puts it there).
// The board page's Agenda tab asks for these through the web app. The Worker (worker/src/agenda.js) decides what an agenda says;
// this draws it as a Google Doc in the agendas folder, and later refreshes only its luncheon table.

// The Drive folder the agendas are kept in. A new fiscal year's folder: set the script property AGENDAS_FOLDER_ID to its ID.
const AGENDAS_FOLDER_ID = '1iFJor9qO7tKXp6JVs8TobwpuqFWO0Jh8';
const AGENDA_NAME = /^(\d{4}-\d{2}-\d{2}) APWA NN Agenda$/;
const AGENDA_BLUE = '#1f3a5f';

function agendaBoard_(b) {
  if (b.op === 'agenda-list') return { ok: true, agendas: agendaList_().slice(0, 6).map(agendaPublic_) };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.date || ''))) return { ok: false, error: 'Choose the meeting date.' };
  if (b.op === 'agenda-make') return agendaMake_(b);
  if (b.op === 'agenda-update') return agendaUpdate_(b);
  return { ok: false, error: 'op' };
}

const agendaPublic_ = function (a) { return { date: a.date, name: a.name, url: a.url }; };

/** The agendas made as Google Docs, newest meeting first. Word files in the folder are left alone. */
function agendaList_() {
  const it = DriveApp.getFolderById(propSheetId_('AGENDAS_FOLDER_ID', AGENDAS_FOLDER_ID)).getFilesByType('application/vnd.google-apps.document'), out = [];
  while (it.hasNext()) {
    const f = it.next(), m = AGENDA_NAME.exec(f.getName());
    if (m) out.push({ date: m[1], name: f.getName(), id: f.getId(), url: f.getUrl() });
  }
  return out.sort(function (x, y) { return x.date < y.date ? 1 : -1; });
}

function agendaMake_(b) {
  const all = agendaList_(), same = all.filter(function (a) { return a.date === b.date; })[0];
  if (same) return { ok: false, error: 'There is already an agenda for that meeting. Use Update luncheons, or rename the old one first.' };
  const before = all.filter(function (a) { return a.date < b.date; })[0];
  const kept = before ? agendaCarry_(DocumentApp.openById(before.id).getBody(), agendaSeen_(before.id)) : { actions: [], ideas: [], typed: {} };
  const name = b.date + ' APWA NN Agenda';
  const doc = DocumentApp.create(name), file = DriveApp.getFileById(doc.getId());
  try {
    const seen = agendaDraw_(doc.getBody(), b.blocks || [], kept);
    doc.saveAndClose();
    file.moveTo(DriveApp.getFolderById(propSheetId_('AGENDAS_FOLDER_ID', AGENDAS_FOLDER_ID)));
    agendaRemember_(doc.getId(), seen);
  } catch (e) {
    file.setTrashed(true);   // no half-made agenda is left behind
    throw e;
  }
  return { ok: true, agenda: { date: b.date, name: name, url: file.getUrl() }, carried: kept.actions.length, from: before ? before.date : '' };
}

/** Fills in the luncheon table again. Everything else in the document stays as people left it. */
function agendaUpdate_(b) {
  const a = agendaList_().filter(function (x) { return x.date === b.date; })[0];
  if (!a) return { ok: false, error: 'There is no agenda for that meeting yet.' };
  const doc = DocumentApp.openById(a.id), table = agendaTable_(doc.getBody(), 'Month', 'Still needed');
  if (!table) return { ok: false, error: 'The luncheon table was not found in the agenda. Its first row must start with Month and end with Still needed.' };
  const last = agendaSeen_(a.id), seen = {}, changed = [];
  (b.rows || []).forEach(function (r) {
    let row = null;
    for (let i = 1; i < table.getNumRows(); i++) if (agendaText_(table.getRow(i), 0).split('\n')[0] === r.month) row = table.getRow(i);
    const was = last[r.month] || [], site = [r.speaker || '', r.topic || '', r.sponsor || ''];
    if (!row) {
      row = table.appendTableRow();
      agendaRowCells_(r).forEach(function (x) { row.appendTableCell(x); });
      agendaPlain_(row);
      changed.push(r.month);
    } else {
      const now = site.map(function (x, i) { return agendaMerge_(agendaText_(row, i + 1), x, was[i]); });
      const cells = now.concat(agendaNeeds_(now, r.asked));
      cells.forEach(function (x, i) {
        if (agendaText_(row, i + 1) === x) return;
        row.getCell(i + 1).setText(x);
        if (x) row.getCell(i + 1).editAsText().setFontFamily('Arial').setFontSize(9).setBold(false);
        if (changed.indexOf(r.month) < 0) changed.push(r.month);
      });
    }
    seen[r.month] = site;
  });
  doc.saveAndClose();
  agendaRemember_(a.id, seen);
  return { ok: true, agenda: agendaPublic_(a), changed: changed };
}

/** What a cell should say: the website's words, unless it has none and a person typed something, or what they typed already includes them. */
function agendaMerge_(now, site, was) {
  if (was !== undefined && now === was) return site;
  if (!site) return now;
  return site.split('\n').every(function (x) { return now.indexOf(x) >= 0; }) ? now : site;
}

/** cells: speaker, topic, sponsor. asked: companies that offered to sponsor and are not confirmed. */
function agendaNeeds_(cells, asked) {
  const out = [], who = asked && asked.length ? ' (asked: ' + asked.join(', ') + ')' : '';
  if (!cells[0]) out.push('Speaker');
  if (!cells[1]) out.push('Topic');
  if (!cells[2]) out.push('Sponsor' + who);
  else if (cells[2].indexOf('\n') < 0) out.push('Second sponsor' + who);
  return out.join('\n') || 'Nothing';
}
function agendaRowCells_(r, typed) {
  const c = [r.speaker || '', r.topic || '', r.sponsor || ''].map(function (x, i) { return agendaMerge_((typed || [])[i] || '', x); });
  return [r.month].concat(c, agendaNeeds_(c, r.asked));
}

const agendaText_ = function (row, i) { return i < row.getNumCells() ? row.getCell(i).getText().trim() : ''; };
function agendaRemember_(id, seen) { PropertiesService.getScriptProperties().setProperty('AGENDA_' + id, JSON.stringify(seen)); }
/** What the website last put in this agenda's luncheon table. Nothing on record means everything there was typed by hand. */
function agendaSeen_(id) {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('AGENDA_' + id) || '{}'); } catch (e) { return {}; }
}
function agendaTable_(body, first, lastHead) {
  return body.getTables().filter(function (t) {
    const h = t.getNumRows() ? t.getRow(0) : null;
    return h && agendaText_(h, 0) === first && agendaText_(h, h.getNumCells() - 1) === lastHead;
  })[0] || null;
}

/** From the last agenda: action items with nothing in their Done column, the Future ideas list, and what people typed in the luncheon table. */
function agendaCarry_(body, last) {
  const out = { actions: [], ideas: [], typed: {} }, lunch = agendaTable_(body, 'Month', 'Still needed'), t = agendaTable_(body, 'Action item', 'Done');
  for (let i = 1; t && i < t.getNumRows(); i++) {
    const row = t.getRow(i), c = [0, 1, 2, 3].map(function (n) { return agendaText_(row, n); });
    if (c[0] && !c[3]) out.actions.push([c[0], c[1], c[2], '']);
  }
  for (let i = 1; lunch && i < lunch.getNumRows(); i++) {
    const row = lunch.getRow(i), month = agendaText_(row, 0).split('\n')[0], was = last[month] || [];
    out.typed[month] = [1, 2, 3].map(function (n) { const x = agendaText_(row, n); return x === was[n - 1] ? '' : x; });
  }
  let on = false;
  for (let i = 0; i < body.getNumChildren(); i++) {
    const el = body.getChild(i), type = el.getType();
    if (type === DocumentApp.ElementType.PARAGRAPH) {
      const p = el.asParagraph();
      if (p.getHeading() === DocumentApp.ParagraphHeading.HEADING1) on = p.getText().trim() === 'Future ideas';
    } else if (on && type === DocumentApp.ElementType.LIST_ITEM) {
      const text = el.asListItem().getText().trim();
      if (text) out.ideas.push(text);
    }
  }
  return out;
}

const agendaPlain_ = function (row) { row.editAsText().setFontFamily('Arial').setBold(false).setFontSize(9); };

/** Draws the blocks. Returns what the luncheon table said, so an update can tell typed words from the website's. */
function agendaDraw_(body, blocks, kept) {
  const H = DocumentApp.ParagraphHeading, seen = {};
  body.setMarginTop(54).setMarginBottom(54).setMarginLeft(72).setMarginRight(72);
  const para = function (text, heading, size, color, before) {
    const p = body.appendParagraph(text).setHeading(heading).setSpacingBefore(before || 0).setSpacingAfter(4);
    if (text) p.editAsText().setFontFamily('Arial').setFontSize(size).setForegroundColor(color).setBold(heading !== H.NORMAL);
    return p;
  };
  blocks.forEach(function (x) {
    if (x.t === 'title') para(x.text, H.TITLE, 20, AGENDA_BLUE);
    else if (x.t === 'sub') para(x.text, H.SUBTITLE, 14, '#444444');
    else if (x.t === 'h1') para(x.text, H.HEADING1, 14, AGENDA_BLUE, 14);
    else if (x.t === 'h2') para(x.text, H.HEADING2, 11, AGENDA_BLUE, 10);
    else if (x.t === 'p') para(x.text, H.NORMAL, 10, '#000000');
    else if (x.t === 'ul') {
      if (x.label) para(x.label, H.NORMAL, 10, '#000000', 4).editAsText().setBold(true);
      const items = x.name === 'ideas' ? kept.ideas.concat(x.items || []) : x.items || [];
      (items.length ? items : ['']).forEach(function (text) {
        const li = body.appendListItem(text).setGlyphType(DocumentApp.GlyphType.BULLET);
        li.setHeading(H.NORMAL).setSpacingBefore(0).setSpacingAfter(0);
        if (text) li.editAsText().setFontFamily('Arial').setFontSize(10).setForegroundColor('#000000').setBold(false);
      });
    } else if (x.t === 'table') {
      let rows = x.rows || [];
      if (x.name === 'luncheons') {
        rows = (x.luncheons || []).map(function (r) { return agendaRowCells_(r, kept.typed[r.month]); });
        (x.luncheons || []).forEach(function (r) { seen[r.month] = [r.speaker || '', r.topic || '', r.sponsor || '']; });
      }
      if (x.name === 'actions') rows = kept.actions.concat(rows, [['', '', '', ''], ['', '', '', ''], ['', '', '', '']]);
      const table = body.appendTable([x.head].concat(rows));
      table.setBorderColor('#b7c0cc');
      table.editAsText().setFontFamily('Arial').setFontSize(9).setForegroundColor('#000000').setBold(false);
      const head = table.getRow(0);
      head.editAsText().setBold(true);
      for (let i = 0; i < head.getNumCells(); i++) head.getCell(i).setBackgroundColor('#e6ecf3');
      (x.widths || []).forEach(function (w, i) { table.setColumnWidth(i, w); });
    }
  });
  const first = body.getChild(0);   // a new document starts with one empty paragraph
  if (first.getType() === DocumentApp.ElementType.PARAGRAPH && !first.asParagraph().getText()) body.removeChild(first);
  return seen;
}
