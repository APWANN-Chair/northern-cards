import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import zlib from 'node:zlib';

const src = fs.readFileSync(new URL('../board.html', import.meta.url), 'utf8');
const js = /<script>([\s\S]*)<\/script>/.exec(src)[1].replace('/*CHECKIN*/""', '"/api/board"')
  .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nthis.__test = { showEmail, initEmailState, textRows, xlsxSheets, peopleFrom };');

function page(answer) {
  const els = new Map(), calls = [];
  const el = (html = '') => ({ innerHTML: html, textContent: '', className: '', value: '', style: {}, dataset: {}, setAttribute() {}, cloneNode() { return el(this.innerHTML); }, replaceWith() {}, querySelectorAll: () => [] });
  const $ = (s) => { if (!els.has(s)) els.set(s, el()); return els.get(s); };
  const ctx = vm.createContext({
    location: { hostname: 'apwann.org', hash: '#email', protocol: 'https:', assign() {} }, history: { replaceState() {} },
    document: { querySelector: $, getElementById: (id) => $('#' + id), querySelectorAll: () => [], visibilityState: 'visible' },
    navigator: { clipboard: { writeText: async (t) => { calls.copied = t; } } }, localStorage: { getItem: () => null, setItem: (k, v) => { calls.stored = v; }, removeItem() {}, length: 0 },
    crypto: globalThis.crypto, TextEncoder, TextDecoder, Response, Blob, DecompressionStream, URL, confirm: (q) => { (calls.asked ||= []).push(q); return calls.say !== false; },
    addEventListener() {}, removeEventListener() {}, setInterval, clearInterval, setTimeout, clearTimeout,
    fetch: async (url, init) => {
      if (url === '../events.json') return { ok: true, status: 200, json: async () => [{ id: 'EV9', name: 'March Luncheon', start: '2027-03-18T18:30:00Z', when: 'Mar 18' }] };
      const op = url.replace('/api/board/email/', ''), body = init?.body ? JSON.parse(init.body) : null;
      calls.push([op, body]);
      return { ok: true, status: 200, redirected: false, json: async () => ({ ok: true, ...(await answer?.(op, body, $)) }) };
    },
  });
  vm.runInContext(js, ctx);
  return { ...ctx.__test, $, calls };
}

/** A small .xlsx: { part name: xml }. */
function xlsx(parts) {
  const enc = new TextEncoder(), local = [], central = [];
  let at = 0;
  for (const [name, xml] of Object.entries(parts)) {
    const raw = Buffer.from(xml), data = zlib.deflateRawSync(raw), n = enc.encode(name);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    local.push(h, n, data); central.push(c, n);
    at += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(central), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(parts).length, 10); e.writeUInt32LE(dir.length, 12); e.writeUInt32LE(at, 16);
  const b = Buffer.concat([...local, dir, e]);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
}
const plain = (x) => JSON.parse(JSON.stringify(x));

test('people come out of CSV, pasted text and Excel files with their names, once each', async () => {
  const p = page();
  const csv = p.peopleFrom(p.textRows('No,First Name,Last Name,Email\r\n1,Pat,"O\'Neil, Jr",PAT@x.gov\r\n2,Lee,Wu,lee@x.gov; lee@home.net\r\n3,Pat,Again,pat@x.gov\r\n4,Bad,One,bad@nowhere\r\n5,,,\r\n'));
  assert.deepEqual(plain(csv.people), [{ email: 'pat@x.gov', name: "Pat O'Neil, Jr" }, { email: 'lee@x.gov', name: 'Lee Wu' }, { email: 'lee@home.net', name: '' }]);
  assert.deepEqual([csv.same, plain(csv.bad)], [1, ['bad@nowhere']]);
  assert.deepEqual(plain(p.peopleFrom([['Lee Wu <lee@x.gov>, "Ann Day" <ann@x.gov>']]).people), [{ email: 'lee@x.gov', name: 'Lee Wu' }, { email: 'ann@x.gov', name: 'Ann Day' }]);
  assert.deepEqual(plain(p.peopleFrom(p.textRows('City of Reno\tMember\nJo Hill\tjo@x.gov')).people), [{ email: 'jo@x.gov', name: 'Jo Hill' }]);

  const book = xlsx({
    'xl/sharedStrings.xml': '<sst><si><t>Member</t></si><si><t>E-mail</t></si><si><r><t>Ana </t></r><r><t xml:space="preserve">R&amp;D</t></r></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Notes</t></is></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" s="1"/><c r="C2" t="str"><f>x</f><v>ana@x.gov</v></c></row></sheetData></worksheet>',
  });
  const { sheets, hidden } = await p.xlsxSheets(book);
  assert.equal(hidden, 0);
  assert.deepEqual(plain(sheets[1].rows), [['Member', '', 'E-mail'], ['Ana R&D', '', 'ana@x.gov']]);
  assert.deepEqual(plain(p.peopleFrom(sheets[1].rows).people), [{ email: 'ana@x.gov', name: 'Ana R&D' }]);
  await assert.rejects(p.xlsxSheets(new ArrayBuffer(100)), /not a spreadsheet/);
});

test('no address is joined to its neighbour, quietly dropped, or taken from a hidden row or sheet', async () => {
  const p = page(), mails = (rows) => plain(p.peopleFrom(rows).people.map((x) => x.email));
  assert.deepEqual(mails(p.textRows('email\rjane@x.com\rbob@y.org\ral@z.org')), ['jane@x.com', 'bob@y.org', 'al@z.org']);
  const mixed = p.peopleFrom([['a@b.com, jane@gmail'], ['c@d.com/e@f.com|-g@h.com'], ['\u{201c}i@j.com\u{201d}\u{200b}'], ['mailto:k@l.com.']]);
  assert.deepEqual(plain(mixed.people.map((x) => x.email)), ['a@b.com', 'c@d.com', 'e@f.com', 'g@h.com', 'i@j.com', 'k@l.com']);
  assert.deepEqual(plain(mixed.bad), ['jane@gmail']);
  assert.deepEqual(plain(p.peopleFrom([['"Smith, Lee" <lee@x.org>']]).people), [{ email: 'lee@x.org', name: 'Smith, Lee' }]);

  const cell = (v) => `<c r="A1" t="inlineStr"><is><t>${v}</t></is></c>`;
  const got = await p.xlsxSheets(xlsx({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Board &amp; Co" sheetId="1" r:id="rId2"/><sheet name="Old" sheetId="2" state="hidden" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<sheetData><row r="1">${cell('old@x.org')}</row></sheetData>`,
    'xl/worksheets/sheet2.xml': `<sheetData><row r="1" spans="1:1"/><row r="2">${cell('in@x.org')}</row><row r="3" hidden="1">${cell('filtered@x.org')}</row></sheetData>`,
  }));
  assert.deepEqual(plain(got), { sheets: [{ name: 'Board & Co', rows: [['in@x.org']] }, { name: 'Old', rows: [] }], hidden: 2 });
});

async function choosing(answer) {
  const p = page((op, body, $) => answer?.(op, body, $) || (op === 'people' ? { people: [{ email: 'm1@x.gov', name: 'Mo One' }, { email: 'm2@x.gov', name: '' }] } : op === 'preview' ? { audienceCount: 3, html: '<p>x</p>' } : { count: 1 }));
  const { $ } = p;
  await p.showEmail();
  $('#em-mode-ann').onclick();
  $('#em-aud').value = 'custom'; $('#em-aud').onchange();
  await new Promise((r) => setTimeout(r, 5));
  $('#em-subj').value = 'Tour'; $('#em-subj').oninput();
  $('#em-msg-body').innerHTML = '<p>Meet at 9</p>'; $('#em-msg-body').oninput();
  return p;
}
const type = ($, text) => { $('#em-pick-text').value = text; $('#em-pick-add').onclick(); };

test('People I Choose: nobody ticked at first, pasted people ticked, only ticked ones are sent, none kept on the device', async () => {
  const { $, calls } = await choosing();
  assert.match($('#em-pick-count').textContent, /^0 of 2 chosen/);
  await $('#em-preview').onclick();
  assert.match($('#em-prev-msg').textContent, /Choose at least one person/);
  type($, 'Zed <zed@y.org>, M1@x.gov');
  assert.match($('#em-pick-count').textContent, /2 of 3 chosen\. 1 is not on the listserv/);
  $('#em-pick-list').onchange({ target: { dataset: { mail: 'm2@x.gov' }, checked: true } });
  $('#em-pick-find').value = 'zed'; $('#em-pick-find').oninput();
  assert.match($('#em-pick-count').textContent, /3 of 3 chosen \(2 hidden by the search\)/);
  await $('#em-preview').onclick();
  assert.deepEqual(calls.at(-1)[1].recipients.sort(), ['m1@x.gov', 'm2@x.gov', 'zed@y.org']);
  assert.doesNotMatch(calls.stored, /zed@y\.org/);
  await $('#em-copy').onclick();
  assert.equal(calls.copied, 'm1@x.gov; m2@x.gov');
});

test('a split list saves one draft after another, goes on after a failure, and stops when the message changes', async () => {
  let fail = 1, change = false;
  const { $, calls } = await choosing((op, body, $) => {
    if (op !== 'draft') return null;
    if (change) $('#em-subj').oninput();
    return body.part.index === fail ? { ok: false, error: 'busy' } : { count: 1, threadId: 't' + body.part.index };
  });
  const parts = () => calls.filter((c) => c[0] === 'draft').map((c) => c[1].part.index);
  type($, 'a@y.org, b@y.org, c@y.org');
  $('#em-split').value = '1'; $('#em-split').onchange();
  await $('#em-preview').onclick();
  assert.equal($('#em-draft').textContent, 'Save 3 Drafts in Chapter Gmail');
  await $('#em-draft').onclick();
  assert.match($('#em-draft-msg').textContent, /1 of 3 drafts are in Gmail\. Could not save the draft: busy/);
  assert.equal($('#em-draft').textContent, 'Save the Other 2 Drafts in Chapter Gmail');
  fail = -1;
  await $('#em-draft').onclick();
  assert.deepEqual(parts(), [0, 1, 1, 2]);
  assert.match($('#em-draft-msg').innerHTML, /3 drafts saved[\s\S]*#drafts\/t0[\s\S]*#drafts\/t2/);
  assert.equal($('#em-draft').disabled, true);

  // Saving the same message again is a second copy for everyone, so it asks
  await $('#em-preview').onclick();
  calls.say = false;
  await $('#em-draft').onclick();
  assert.match(calls.asked.at(-1), /3 drafts with this subject and audience were already saved/);
  assert.equal(parts().length, 4);
  calls.say = true;
  change = true;
  await $('#em-draft').onclick();
  assert.deepEqual(parts().slice(4), [0], 'the rest are not saved from a changed message');
  assert.match($('#em-draft-msg').textContent, /1 of 3 drafts are in Gmail\. .*the message changed/);
});

test('Registered for a Luncheon asks which luncheon, and an announcement can carry photos', async () => {
  const { $, calls, initEmailState } = await choosing();
  $('#em-aud').value = 'registered'; $('#em-aud').onchange();
  assert.equal($('#em-ev-wrap').style.display, 'block');
  assert.equal($('#em-pick').style.display, 'none');
  initEmailState().ann.photos = [{ type: 'image/jpeg', data: 'QUJD', caption: '' }];
  await $('#em-preview').onclick();
  const sent = calls.at(-1)[1];
  assert.deepEqual([sent.audience, sent.eventId, sent.recipients, sent.photos.length], ['registered', 'EV9', undefined, 1]);
});

test('the draft names the list that was previewed, and a change while the preview loads drops it', async () => {
  let edit = false;
  const { $, calls } = await choosing((op, body, $) => {
    if (op !== 'preview') return null;
    if (edit) $('#em-subj').oninput();
    return { audienceCount: 1, listId: 'abc', html: '<p>x</p>' };
  });
  type($, 'a@y.org');
  await $('#em-preview').onclick();
  await $('#em-draft').onclick();
  assert.equal(calls.at(-1)[1].listId, 'abc');
  edit = true;
  await $('#em-preview').onclick();
  assert.match($('#em-prev-msg').textContent, /something changed while it was loading/);
  assert.equal($('#em-draft').disabled, true);
});

test('a saved message never goes to the people or the luncheon of another one by itself', async () => {
  const saved = [{ name: 'Mine', data: { mode: 'adhoc', fields: { subject: 'Mine', html: '<p>x</p>', audience: 'custom' } } },
    { name: 'Jan', data: { mode: 'adhoc', fields: { subject: 'Jan', html: '<p>x</p>', audience: 'registered', eventId: 'OVER' } } }];
  const { $, calls } = await choosing((op) => (op === 'saved' ? { messages: saved } : null));
  const load = (name) => { $('#em-msgs').value = name; $('#em-msgs').onchange(); };
  const previews = () => calls.filter((c) => c[0] === 'preview').length;
  type($, 'a@y.org');
  load('Mine');
  assert.match($('#em-msg-note').textContent, /Choose the people again/);
  assert.match($('#em-pick-count').textContent, /^0 of/);
  load('Jan');
  assert.match($('#em-msg-note').textContent, /Choose the luncheon/);
  assert.match($('#em-form').innerHTML, /<option value="">Choose a luncheon/);
  await $('#em-preview').onclick();
  assert.equal(previews(), 0);
  $('#em-ev').value = 'EV9'; $('#em-ev').onchange();
  await $('#em-preview').onclick();
  assert.equal(calls.at(-1)[1].eventId, 'EV9');
});

test('a fancy headline is sent with the message and kept on this device; one too large to keep leaves the words', async () => {
  const { $, calls, initEmailState } = await choosing();
  const ann = initEmailState().ann;
  ann.audience = 'all';
  ann.banner = { text: 'Welcome', code: 'rt1.x', data: 'R0lG' };
  $('#em-subj').oninput();   // this test's storage never gives anything back, as when it is full
  assert.deepEqual(JSON.parse(calls.stored).ann.banner, { text: 'Welcome', code: 'rt1.x', data: '' });
  await $('#em-preview').onclick();
  assert.deepEqual(plain(calls.at(-1)[1].banner), { text: 'Welcome', data: 'R0lG' });
  $('#em-ban-rm').onclick();
  await $('#em-preview').onclick();
  assert.equal(calls.at(-1)[1].banner, undefined);
});
