// A small stand-in for a Google Doc, and a short agenda in the chapter's layout, for agenda.test.mjs.
// A document is { headers: [text], body: [{ p }, { li, level }, { table: [[cell]] }] }. A cell that runs across its row is { across: text }.
export const TYPE = { PARAGRAPH: 'P', LIST_ITEM: 'LI', TABLE: 'T', HEADER_SECTION: 'H', BODY_SECTION: 'B' };

class Text {
  constructor(el) { this.el = el; }
  getText() { return this.el.text; }
  insertText(at, s) { if (at < 0 || at > this.el.text.length) throw new Error('bad offset'); this.el.text = this.el.text.slice(0, at) + s + this.el.text.slice(at); return this; }
  deleteText(a, b) { if (a < 0 || b < a || b >= this.el.text.length) throw new Error('bad range'); this.el.text = this.el.text.slice(0, a) + this.el.text.slice(b + 1); return this; }
  getFontFamily() { this.need(); return 'Arial'; } getFontSize() { this.need(); return 11; }
  setFontFamily() { this.need(); return this; } setFontSize() { this.need(); return this; } setBold() { this.need(); return this; }
  need() { if (!this.el.text) throw new Error('styling empty text'); }
}
class Para {
  constructor(type, text, level = 0) { this.type = type; this.text = text; this.level = level; }
  getType() { return this.type; } asParagraph() { return this; } asListItem() { return this; }
  getText() { return this.text; } setText(t) { if (typeof t !== 'string') throw new Error('text'); this.text = t; return this; } editAsText() { return new Text(this); }
  getNestingLevel() { return this.level; } setNestingLevel(n) { this.level = n; return this; } setListId(li) { if (li.type !== TYPE.LIST_ITEM) throw new Error('not a list'); return this; }
  setAlignment(a) { if (!a) throw new Error('no such alignment'); return this; } copy() { return new Para(this.type, this.text, this.level); }
}
class Cell {
  constructor(text, span = 1) { this.k = String(text).split('\n').map((x) => new Para(TYPE.PARAGRAPH, x)); this.span = span; }
  getText() { return this.k.map((x) => x.text).join('\n'); } getColSpan() { return this.span; } editAsText() { return new Text(this.k[0]); }
  getNumChildren() { return this.k.length; } getChild(i) { return this.k[i]; } removeChild(p) { if (p === this.k.at(-1)) throw new Error("can't remove the last paragraph"); this.k = this.k.filter((x) => x !== p); }
}
class Row {
  constructor(cells, width) { this.c = cells.flatMap((x) => (typeof x === 'string' ? [new Cell(x)] : [new Cell(x.across, width - cells.length + 1), ...Array.from({ length: width - cells.length }, () => new Cell('', 0))])); this.w = width; }
  getNumCells() { return this.c.length; } getCell(i) { if (!this.c[i]) throw new Error('no cell'); return this.c[i]; } copy() { return new Row(this.values(), this.w); }
  values() { return this.c.filter((x) => x.span).map((x) => (x.span > 1 ? { across: x.getText() } : x.getText())); }
}
class Table {
  constructor(rows) { this.type = TYPE.TABLE; const w = Math.max(...rows.map((r) => r.length)); this.r = rows.map((r) => new Row(r, w)); }
  getType() { return this.type; } getNumRows() { return this.r.length; } getRow(i) { return this.r[i]; } appendTableRow(r) { this.r.push(r); return r; } removeRow(i) { this.r.splice(i, 1); }
}
class Section {
  constructor(type, k) { this.type = type; this.k = k; }
  getType() { return this.type; } asHeaderSection() { return this; } getText() { return this.k.map((x) => x.text).join('\n'); } replaceText(a, b) { this.k.forEach((x) => { x.text = x.text.split(a).join(b); }); }
  getNumChildren() { return this.k.length; } getChild(i) { return this.k[i]; } getChildIndex(x) { return this.k.indexOf(x); } getParent() { return this.parent; }
  getTables() { return this.k.filter((x) => x.type === TYPE.TABLE); } removeChild(x) { this.k = this.k.filter((y) => y !== x); } insertListItem(i, li) { this.k.splice(i, 0, li); return li; }
}
export class FakeDoc {
  constructor(spec) {
    this.body = new Section(TYPE.BODY_SECTION, spec.body.map((x) => (x.table ? new Table(x.table) : 'li' in x ? new Para(TYPE.LIST_ITEM, x.li, x.level) : new Para(TYPE.PARAGRAPH, x.p))));
    this.heads = spec.headers.map((h) => new Section(TYPE.HEADER_SECTION, h.map((t) => new Para(TYPE.PARAGRAPH, t))));
    this.body.parent = new Section('DOC', [this.body, ...this.heads]);
  }
  getBody() { return this.body; } saveAndClose() {}
  spec() { return { headers: this.heads.map((h) => h.k.map((p) => p.text)), body: this.body.k.map((x) => (x.type === TYPE.TABLE ? { table: x.r.map((r) => r.values()) } : x.type === TYPE.LIST_ITEM ? { li: x.text, level: x.level } : { p: x.text })) }; }
  headers() { return this.heads.map((h) => h.k.map((p) => p.text).join(' ')); }
  lines() { return this.body.k.filter((x) => x.text).map((x) => x.text); }
  table(first) { const t = this.body.getTables().find((x) => x.r[0].c[0].getText() === first); return t.r.map((r) => r.values().map((v) => v.across ?? v)); }
}

const li = (text, level = 0) => ({ li: text, level });
export const JANUARY = {
  headers: [['APWA NN Agenda', 'January 2027 Board Meeting'], ['January 2027', 'Board Meeting']],
  body: [
    { p: '12:00 – 1:00 PM, Thursday, January 7, 2027' }, { p: 'The Office' },
    { table: [['Board Members', 'Attend?', 'Board Members', 'Attend?'], ['Al - Chair', 'x', 'Bo - Trustee', '']] },
    { table: [[{ across: 'Save the Date!' }], ['Event', 'Date', 'Location'], ['Monthly Luncheon', 'January 21, 2027', 'Atlantis'], ['Social (YP)', 'January 28, 2027, 5:30 PM', 'Track'], ['Monthly Luncheon', 'February 18, 2027', 'Atlantis'], ['Game (YP)', 'March 6, 2027', 'Arena']] },
    { p: 'Agenda Begin Meeting: 12:00 p.m.' },
    li('Action Items:'), li('Al:', 1), li('Discuss swag', 2), li('Minutes 12/3/26 '), li('Chair Report'),
    li('Next membership event:', 1), li('January 21 – Doa Ross, LVVWD – Water', 2), li('February 18 – Kay, GES – Drilling', 2), li('Speakers list:', 1),
    { table: [[{ across: 'SPEAKER LIST' }], ['Month', 'Name', 'Company', 'Topic'], ['January, 2027', 'Doa Ross', 'LVVWD', 'Water'], ['February, 2027', 'Kay', 'GES', 'Drilling'], ['March, 2027', '', '', ''], ['April, 2027', { across: 'Spring Conference' }]] },
    li('Monthly duties', 1), li('January 8: send the newsletter from the Email tab', 2), li('January 19, 5:00 PM: send the final headcount to the venue', 2), li('By each board meeting: confirm the next two speakers', 2),
    li('Sponsors'), li('Inquiries with no month yet: JUB (Mo)', 1),
    { table: [[{ across: 'SPONSORSHIP LIST' }], ['Month', 'Name', 'Company'], ['January, 2027', 'Cy', 'Shaw (inquiry)'], ['February, 2027', '', ''], ['March, 2027', '', ''], ['April, 2027', { across: 'Spring Conference' }]] },
    { p: 'Next Board Meeting: February 4, 2027 @ The Office' },
  ],
};
