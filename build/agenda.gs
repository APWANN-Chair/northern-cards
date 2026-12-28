// APWA Northern Branch - board meeting agendas
//
// Goes in the APWA Check-In project, in a file named Agenda, next to CheckIn.gs (the automatic deploy puts it there).
// The board page's Agenda tab asks for these through the web app. The Worker (worker/src/agenda.js) decides what an agenda says;
// this copies the last agenda (a Google Doc in the chapter's Word layout), rolls it to the new meeting, and later refreshes its luncheon lists.

// The Drive folder the agendas are kept in. A new fiscal year's folder: set the script property AGENDAS_FOLDER_ID to its ID.
const AGENDAS_FOLDER_ID = '1iFJor9qO7tKXp6JVs8TobwpuqFWO0Jh8';
const AGENDA_NAME = /^(\d{4}-\d{2}-\d{2}) APWA NN Agenda$/;
const AGENDA_TALKS = 'SPEAKER LIST', AGENDA_SPONSORS = 'SPONSORSHIP LIST', AGENDA_DAY = /[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}, \d{4}/;
const AGENDA_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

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

/** The new agenda is a copy of the last one, so its look, header, logos and notes come along. What belongs to the old meeting is then replaced. */
function agendaMake_(b) {
  const all = agendaList_(), same = all.filter(function (a) { return a.date === b.date; })[0];
  if (same) return { ok: false, error: 'There is already an agenda for that meeting. Use Update luncheons, or rename the old one first.' };
  const before = all.filter(function (a) { return a.date < b.date; })[0];
  if (!before) return { ok: false, error: 'There is no earlier agenda in the folder to copy.' };
  const name = b.date + ' APWA NN Agenda';
  const file = DriveApp.getFileById(before.id).makeCopy(name, DriveApp.getFolderById(propSheetId_('AGENDAS_FOLDER_ID', AGENDAS_FOLDER_ID)));
  try {
    const doc = DocumentApp.openById(file.getId()), check = agendaRoll_(doc, b.plan || {}, before.date, b.date);
    const filled = agendaFill_(doc.getBody(), b.plan || {}, agendaSeen_(before.id), true);
    doc.saveAndClose();
    agendaRemember_(file.getId(), filled.seen);
    return { ok: true, agenda: { date: b.date, name: name, url: file.getUrl() }, from: before.date, check: check };
  } catch (e) {
    file.setTrashed(true);   // no half-made agenda is left behind
    throw e;
  }
}

/** Fills in the speaker and sponsor lists again. Everything else in the document stays as people left it. */
function agendaUpdate_(b) {
  const a = agendaList_().filter(function (x) { return x.date === b.date; })[0];
  if (!a) return { ok: false, error: 'There is no agenda for that meeting yet.' };
  const doc = DocumentApp.openById(a.id), filled = agendaFill_(doc.getBody(), b.plan || {}, agendaSeen_(a.id), false);
  doc.saveAndClose();
  agendaRemember_(a.id, filled.seen);
  return { ok: true, agenda: agendaPublic_(a), changed: filled.changed };
}

// ---- Rolling a copied agenda to the new meeting ----

/** Changes the dates, attendance, Save the Date list and duty dates. Returns what it could not work out, for a person to check. */
function agendaRoll_(doc, plan, was, date) {
  const body = doc.getBody(), check = [];
  const old = AGENDA_MONTHS[Number(was.slice(5, 7)) - 1] + ' ' + was.slice(0, 4), root = body.getParent();
  let heads = 0;
  for (let i = 0; i < root.getNumChildren(); i++) {   // the first page has its own header
    const part = root.getChild(i);
    if (part.getType() !== DocumentApp.ElementType.HEADER_SECTION || part.asHeaderSection().getText().indexOf(old) < 0) continue;
    part.asHeaderSection().replaceText(old, plan.title);
    heads++;
  }
  if (!heads) check.push('the month in the page header');

  let day = false, next = false, minutes = false;
  for (let i = 0; i < body.getNumChildren(); i++) {
    const p = agendaPara_(body.getChild(i)), text = p ? p.getText() : '';
    if (!day && AGENDA_DAY.test(text)) {
      day = true;
      const time = text.slice(0, text.search(AGENDA_DAY)).replace(/[,\s]+$/, ''), place = agendaPara_(body.getChild(i + 1));
      agendaSwap_(p, AGENDA_DAY.exec(text)[0], plan.day);
      if (time && plan.time && time.replace(/\s/g, '') !== plan.time.replace(/\s/g, '')) { agendaSwap_(p, time, plan.time); check.push('the Begin Meeting time'); }
      if (plan.place && place && place.getText().trim() && place.getText().trim() !== plan.place) agendaSwap_(place, place.getText().trim(), plan.place);
    } else if (/^Next Board Meeting/.test(text) && /[A-Z][a-z]+ \d{1,2}, \d{4}/.test(text)) {
      next = true;
      agendaSwap_(p, /[A-Z][a-z]+ \d{1,2}, \d{4}/.exec(text)[0], plan.next);
    } else if (/^Minutes \d+\/\d+\/\d+/.test(text)) {
      minutes = true;
      agendaSwap_(p, /\d+\/\d+\/\d+/.exec(text)[0], Number(was.slice(5, 7)) + '/' + Number(was.slice(8)) + '/' + was.slice(2, 4));
    }
  }
  if (!day) check.push('the meeting date at the top');
  if (!minutes) check.push('the date of the minutes');
  if (!next) check.push('the next meeting date at the end');

  const who = agendaTable_(body, 'Board Members');
  for (let i = 1; who && i < who.getNumRows(); i++) {
    for (let c = 1; c < who.getRow(i).getNumCells(); c += 2) if (agendaText_(who.getRow(i), c)) agendaCell_(who.getRow(i).getCell(c), '');
  }
  if (!agendaSaveDates_(agendaTable_(body, 'Save the Date!'), plan.luncheons || [], date)) check.push('the Save the Date list');

  agendaLists_(body, /^Monthly duties$/).forEach(function (list) {
    list.items.forEach(function (li) {
      const m = /^(.*?):\s+(.*)$/.exec(li.getText());   // "January 19, 5:00 PM: send the final headcount..."
      if (!m) return;
      const duty = (plan.duties || []).filter(function (d) { return m[2].toLowerCase().indexOf(d.find) === 0; })[0];
      if (duty) { if (duty.when !== m[1]) agendaSwap_(li, m[1], duty.when); }
      else if (/^[A-Z][a-z]+ \d{1,2}\b/.test(m[1])) check.push('the date of "' + m[2].slice(0, 60) + '"');
    });
  });
  return check;
}

/** Drops what is over, adds the coming luncheons, and puts the list in date order. */
function agendaSaveDates_(table, luncheons, date) {
  if (!table || table.getNumRows() < 3) return false;
  const rows = [], when = function (text) {   // the last day named: "November 12 to December 11, 2026"
    const days = text.match(/[A-Z][a-z]+ \d{1,2}/g), year = /\b20\d\d\b/.exec(text), last = days && days[days.length - 1].split(' ');
    const m = last ? AGENDA_MONTHS.indexOf(last[0]) : -1;
    return m < 0 || !year ? '' : year[0] + '-' + ('0' + (m + 1)).slice(-2) + '-' + ('0' + last[1]).slice(-2);
  };
  let place = 'Atlantis';
  for (let i = 2; i < table.getNumRows(); i++) {
    const c = [0, 1, 2].map(function (n) { return agendaText_(table.getRow(i), n); }), on = when(c[1]);
    if (/luncheon/i.test(c[0]) && c[2]) place = c[2];
    if (c.join('') && (!on || on >= date)) rows.push({ on: on || '9999', c: c });
  }
  luncheons.forEach(function (l) {
    if (!rows.some(function (r) { return r.on === l.date; })) rows.push({ on: l.date, c: ['Monthly Luncheon', l.label + ', ' + l.date.slice(0, 4), place] });
  });
  rows.sort(function (x, y) { return x.on < y.on ? -1 : x.on > y.on ? 1 : 0; });
  while (table.getNumRows() - 2 < rows.length) table.appendTableRow(table.getRow(table.getNumRows() - 2).copy());   // two up, to keep the stripes
  while (table.getNumRows() - 2 > Math.max(rows.length, 1)) table.removeRow(table.getNumRows() - 1);
  const like = table.getRow(1).getCell(0);
  for (let i = 2; i < table.getNumRows(); i++) {
    [0, 1, 2].forEach(function (n) {
      const x = rows[i - 2] ? rows[i - 2].c[n] : '';
      if (agendaText_(table.getRow(i), n) !== x) agendaCell_(table.getRow(i).getCell(n), x, like);
    });
  }
  return true;
}

// ---- The speaker and sponsor lists ----

/** Puts the website's speakers and sponsors in the two lists and the "Next membership event" lines. */
function agendaFill_(body, plan, last, fresh) {
  const talks = agendaTable_(body, AGENDA_TALKS), sponsors = agendaTable_(body, AGENDA_SPONSORS), seen = {}, changed = [], talk = {};
  if (!talks || !sponsors) throw new Error('The ' + (talks ? AGENDA_SPONSORS : AGENDA_TALKS) + ' table was not found in the agenda. Its first row must say exactly that.');
  Object.keys(last).forEach(function (k) { seen[k] = last[k]; });
  const first = (plan.rows || [])[0];
  if (fresh && first) [talks, sponsors].forEach(function (t) { agendaNewYear_(t, first.month); });

  (plan.rows || []).forEach(function (r) {
    const was = last[r.month] || [], site = [r.name || '', r.company || '', r.topic || '', r.contact || '', r.sponsor || ''];
    const put = function (table, from, count, sure) {
      const row = agendaRow_(table, r.month);
      if (!row) return false;
      if (agendaFixed_(table, row)) {   // "Joint APWA/ASCE Charity Luncheon" across the row: only confirmed sponsors are added after it
        const now = agendaText_(row, 1), names = site[4].split(', ');
        if (table !== sponsors || !sure || !site[4] || names.every(function (x) { return now.indexOf(x) >= 0; })) return false;
        agendaCell_(row.getCell(1), now.split(':')[0] + ': ' + site[4], row.getCell(0));
        return true;
      }
      const now = [], next = [];
      for (let i = 0; i < count; i++) {
        now.push(agendaText_(row, i + 1));
        next.push(agendaMerge_(now[i], site[from + i], was[from + i], sure));
      }
      const key = table === sponsors ? 1 : 0, a = now[key].replace(' (inquiry)', ''), b = next[key].replace(' (inquiry)', '');
      const other = a && b && a.indexOf(b) < 0 && b.indexOf(a) < 0;   // someone else now: the old person's details go too
      let did = false;
      next.forEach(function (x, i) {
        if (other && i !== key && !site[from + i]) x = '';
        if (x === now[i]) return;
        agendaCell_(row.getCell(i + 1), x, row.getCell(0));
        did = true;
      });
      return did;
    };
    talk[r.month] = put(talks, 0, 3, !!r.sure);
    const paid = put(sponsors, 3, 2, !r.inquiry);
    if (talk[r.month] || paid) changed.push(r.month);
    seen[r.month] = site;
  });

  const event = agendaLists_(body, /^Next membership event/)[0];
  if (event) {
    (plan.luncheons || []).forEach(function (l, i) {
      const row = agendaRow_(talks, l.month), fixed = row && agendaFixed_(talks, row), c = [1, 2, 3].map(function (n) { return row ? agendaText_(row, n) : ''; });
      const who = fixed ? c[0] : [c[0], c[1]].filter(String).join(', ') || 'speaker to be confirmed';
      const text = [l.label, who, fixed ? '' : c[2]].filter(String).join(' – ');
      let li = fresh ? event.items[i] : event.items.filter(function (x) { return new RegExp('^' + l.label + '(?!\\d)').test(x.getText()); })[0];
      if (!fresh && (!li || !talk[l.month])) return;
      if (!li) {
        const from = event.items[event.items.length - 1];
        li = body.insertListItem(body.getChildIndex(from || event.head) + 1, (from || event.head).copy());
        li.setListId(event.head).setNestingLevel(event.head.getNestingLevel() + 1);
        event.items.push(li);
      }
      agendaSay_(li, text, event.head);
    });
    if (fresh) event.items.slice((plan.luncheons || []).length).forEach(function (li) { body.removeChild(li); });
  }

  const open = (agendaLists_(body, /^Inquiries with no month yet/)[0] || {}).head;
  if (open) {
    const now = open.getText().replace(/^[^:]*:?\s*/, '').trim(), next = agendaMerge_(now, plan.open || 'none', last.open, true);
    if (now !== next) { agendaSay_(open, 'Inquiries with no month yet: ' + next, open); changed.push('sponsor inquiries'); }
    seen.open = plan.open || 'none';
  }
  return { seen: seen, changed: changed };
}

/** What a cell should say. sure: the website's words are approved, so they win over typed ones; if not (a Square listing, an inquiry), they only fill a blank. */
function agendaMerge_(now, site, was, sure) {
  if (was !== undefined && now === was) return site;   // nobody has touched it since the website filled it in
  if (!site || (!sure && now)) return now;
  if (now.indexOf('(inquiry)') >= 0) return site;
  return site.split(', ').every(function (x) { return now.indexOf(x) >= 0; }) ? now : site;
}

/** The lists run July to June. In a new year the same months move up a year and empty out; rows that run across, like Spring Conference, stay. */
function agendaNewYear_(table, month) {
  const years = [];
  for (let i = 2; i < table.getNumRows(); i++) years.push(agendaText_(table.getRow(i), 0));
  if (agendaRow_(table, month) || !years.some(function (x) { return x.split(',')[0] === month.split(' ')[0]; })) return;
  for (let i = 2; i < table.getNumRows(); i++) {
    const row = table.getRow(i), m = /^([A-Z][a-z]+), (\d{4})$/.exec(agendaText_(row, 0));
    if (!m) continue;
    agendaSwap_(row.getCell(0), m[2], String(Number(m[2]) + 1));
    if (agendaFixed_(table, row)) { if (agendaText_(row, 1).indexOf(':') > 0) agendaCell_(row.getCell(1), agendaText_(row, 1).split(':')[0], row.getCell(0)); }
    else for (let c = 1; c < row.getNumCells(); c++) if (agendaText_(row, c)) agendaCell_(row.getCell(c), '');
  }
}

// ---- Small helpers ----

const agendaText_ = function (row, i) { return i < row.getNumCells() ? row.getCell(i).getText().trim() : ''; };
function agendaRemember_(id, seen) { PropertiesService.getScriptProperties().setProperty('AGENDA_' + id, JSON.stringify(seen)); }
/** What the website last put in this agenda's lists. Nothing on record means everything there was typed by hand. */
function agendaSeen_(id) {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('AGENDA_' + id) || '{}'); } catch (e) { return {}; }
}
function agendaTable_(body, first) {
  return body.getTables().filter(function (t) { return t.getNumRows() && agendaText_(t.getRow(0), 0) === first; })[0] || null;
}
/** The row for "January 2027", written in the document as "January, 2027". */
function agendaRow_(table, month) {
  for (let i = 2; i < table.getNumRows(); i++) if (agendaText_(table.getRow(i), 0).replace(',', '') === month) return table.getRow(i);
  return null;
}
/** One cell across the whole row, such as "Spring Conference". */
function agendaFixed_(table, row) { return row.getNumCells() < table.getRow(1).getNumCells() || row.getCell(1).getColSpan() > 1; }

function agendaPara_(el) {
  const T = DocumentApp.ElementType;
  return el.getType() === T.PARAGRAPH ? el.asParagraph() : el.getType() === T.LIST_ITEM ? el.asListItem() : null;
}
/** Every list item matching the pattern, each with the items indented under it. */
function agendaLists_(body, pattern) {
  const out = [];
  let on = null;
  for (let i = 0; i < body.getNumChildren(); i++) {
    const el = body.getChild(i);
    if (el.getType() !== DocumentApp.ElementType.LIST_ITEM) { on = null; continue; }
    const li = el.asListItem();
    if (on && li.getNestingLevel() > on.head.getNestingLevel()) { on.items.push(li); continue; }
    on = null;
    if (pattern.test(li.getText().trim())) out.push(on = { head: li, items: [] });
  }
  return out;
}

/** Replaces words inside an element. The new ones go in next to the old before those are removed, so they take on the same look. */
function agendaSwap_(el, old, text) {
  const t = el.editAsText(), at = t.getText().indexOf(old);
  if (at < 0 || !old || !text || old === text) return;
  t.insertText(at + 1, text);
  if (old.length > 1) t.deleteText(at + 1 + text.length, at + text.length + old.length - 1);
  t.deleteText(at, at);
}
function agendaSay_(p, text, like) {
  const from = like.editAsText(), font = from.getFontFamily(0), size = from.getFontSize(0);
  p.setText(text);
  const t = p.editAsText();
  if (font) t.setFontFamily(font);
  if (size) t.setFontSize(size);
}
/** Sets a table cell to one centered line that looks like the cell given. */
function agendaCell_(cell, text, like) {
  while (cell.getNumChildren() > 1) cell.removeChild(cell.getChild(0));   // the last paragraph of a cell cannot be removed
  const p = cell.getChild(0).asParagraph();
  if (!text) { p.setText(''); return; }
  agendaSay_(p, text, like);
  p.editAsText().setBold(false);
  p.setAlignment(DocumentApp.HorizontalAlignment.CENTER);
}
