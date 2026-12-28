import assert from 'node:assert/strict';
import test from 'node:test';
import { copyEmails, countUncopied, editionMonth, noteDraft } from '../src/email-copies.js';
import { changeSavedMessage } from '../src/email-saved.js';
import { createHandler } from '../src/index.js';
import { createMemoryKV } from './helpers.mjs';

const NOW = Date.parse('2027-01-06T05:00:00Z');   // January 5 in Reno
function setup() {
  const env = { APWA_KV: createMemoryKV(), CHECKIN_URL: 'https://script.test/exec', DRAFT_API_KEY: 'k1' };
  const asked = [], fail = new Set();
  const deps = { fetchImpl: async (url, init) => {
    const b = JSON.parse(init.body);
    if (fail.has(b.name)) return Response.json({ ok: false, error: 'no folder' });
    asked.push(b);
    return Response.json({ ok: true, pdf: true });
  } };
  const save = (name, data, at = NOW) => changeSavedMessage(env, { name, data }, 'a@nv.gov', at);
  return { env, deps, asked, fail, save };
}

test('saved messages are copied once, again after a change, and a deleted one keeps its copy', async () => {
  const { env, deps, asked, save } = setup();
  await save('Q&A / <Lunch>', { mode: 'adhoc', fields: { subject: 'S <1>', html: '<p>Hello <b>all</b></p>', photos: [{ type: 'image/png', data: 'iVBORw0KGgo=', caption: 'Us & them' }] }, cal: { on: true, title: 'T', date: '2027-01-21', start: '11:30', end: '13:15', details: 'a\nb' } });
  await save('News', { mode: 'newsletter', fields: { subject: 'N', noteHtml: '<p>Note</p>', newsHtml: '<p><br></p>', ypNextHtml: '<p>Soon</p>' } });
  assert.equal(await copyEmails(env, deps), 2);
  const [a, n] = asked;
  assert.deepEqual([a.op, a.key, a.kind, a.name], ['file-email', 'k1', 'template', 'Q&A <Lunch>']);
  assert.match(a.html, /<h1>Q&amp;A \/ &lt;Lunch&gt;<\/h1><p><b>Subject:<\/b> S &lt;1&gt;<\/p><p><b>Type:<\/b> Announcement<\/p><h2>Message<\/h2><p>Hello <b>all<\/b><\/p>/);
  assert.match(a.html, /src="data:image\/png;base64,iVBORw0KGgo="[^>]*><br>Us &amp; them/);
  assert.match(a.html, /When:<\/b> 2027-01-21, 11:30 to 13:15[\s\S]*a<br>b/);
  assert.deepEqual([JSON.parse(a.data).name, JSON.parse(a.data).data.fields.subject], ['Q&A / <Lunch>', 'S <1>'], 'enough to put it back on the board');
  assert.deepEqual([a.month, n.kind, n.month], ['', 'newsletter', '2027-01']);
  assert.match(n.html, /Chair’s note<\/h2><p>Note<\/p><h2>Young Professionals: coming up<\/h2><p>Soon<\/p><\/body>/);

  assert.equal(await copyEmails(env, deps), 0);
  await save('News', { mode: 'newsletter', fields: { subject: 'N2' } }, NOW + 1000);
  assert.equal(await copyEmails(env, deps), 1);
  await changeSavedMessage(env, { name: 'News', remove: true }, 'a@nv.gov', NOW);
  assert.equal(await copyEmails(env, deps), 0);
  assert.deepEqual(Object.keys(await env.APWA_KV.get('email:copied', 'json')), ['Q&A / <Lunch>']);
});

test('one that fails does not hold up the rest, is tried again, and the board is told after a few hours', async () => {
  const { env, deps, asked, fail, save } = setup();
  await save('A', { fields: {} });
  await save('B', { fields: {} });
  fail.add('A');
  await assert.rejects(copyEmails(env, deps), /no folder/);
  assert.deepEqual(asked.map((x) => x.name), ['B']);
  assert.deepEqual([await countUncopied(env, NOW + 3600e3), await countUncopied(env, NOW + 4 * 3600e3)], [0, 1]);
  fail.clear();
  assert.equal(await copyEmails(env, deps), 1);
  assert.equal(await countUncopied(env, NOW + 4 * 3600e3), 0);
});

test('a drafted email is copied with its pictures and the names of its attachments, dated in Reno; never more than asked', async () => {
  const { env, deps, asked, fail } = setup();
  const m = { mode: 'newsletter', subject: 'News: Jan/Feb', html: '<html><body><img src="cid:p1"></body></html>', inline: [{ cid: 'p1', type: 'image/png', data: 'QUJD' }], attachments: [{ filename: 'Flyer & map.pdf', data: 'x' }] };
  await noteDraft(env, m, NOW);
  await noteDraft(env, m, NOW);
  await noteDraft(env, { mode: 'adhoc', subject: 'Two', html: '<body></body>' }, NOW);
  fail.add('2027-01-05 Two');
  assert.equal(await copyEmails(env, deps, 1), 1);
  assert.deepEqual([asked[0].kind, asked[0].month, asked[0].name, asked[0].data], ['newsletter', '2027-01', '2027-01-05 News: Jan Feb', '']);
  assert.match(asked[0].html, /src="data:image\/png;base64,QUJD"><p>Attached to the email \(not kept here\): Flyer &amp; map\.pdf<\/p><\/body>/);
  await assert.rejects(copyEmails(env, deps));
  fail.clear();
  assert.equal(await copyEmails(env, deps), 1);
  assert.deepEqual([asked[1].kind, asked[1].month, asked[1].name], ['announcement', '2027-01', '2027-01-05 Two']);
  assert.equal((await env.APWA_KV.list({ prefix: 'email-copy:' })).keys.length, 0);
});

test('a newsletter is filed under the month it names, else the month it was made', () => {
  const at = Date.parse('2027-01-01T05:00:00Z');   // still December 31 in Reno
  for (const [texts, month] of [[['APWA Northern Nevada Branch news: January 2027'], '2027-01'], [['Draft', 'Sept. 2027 news'], '2027-09'], [['May 2028', 'June 2027'], '2028-05'],
    [['News: Jan/Feb'], '2026-12'], [['Marketing 2027'], '2026-12'], [['', undefined], '2026-12']]) assert.equal(editionMonth(texts, at), month, String(texts));
});

test('nothing is asked of Google when the script is not set up; the hourly job makes the copies', async () => {
  const { env, deps, asked, save } = setup();
  await save('A', { fields: {} });
  assert.equal(await copyEmails({ APWA_KV: env.APWA_KV }, deps), 0);
  const waits = [];
  await createHandler({ ...deps, sendEmail: async () => {} }).scheduled({ cron: '15 * * * *', scheduledTime: NOW }, env, { waitUntil: (p) => waits.push(p.catch(() => {})) });
  await Promise.all(waits);
  assert.deepEqual(asked.filter((b) => b.op === 'file-email').map((b) => b.name), ['A']);
});
