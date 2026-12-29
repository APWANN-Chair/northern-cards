// The record of luncheons, its page and the calendar people subscribe to (luncheons.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { calendar, creditSponsors, pastHtml, saveTheDates, updateLog } from '../luncheons.mjs';

const read = f => fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', f), 'utf8');
const NOW = new Date('2027-01-25T20:00:00Z');
const ev = (id, date, more = {}) => ({ id, name: id + ' Luncheon', date, start: date + 'T19:30:00.000Z', end: date + 'T21:15:00.000Z', where: 'Atlantis, Reno', url: 'https://sq.test/' + id, topic: 'Bridges', speaker: 'Lee, PE', abstract: ['How we build.'], ...more });

test('a past luncheon stays when its Square listing is deleted; a coming one that left Square is dropped', () => {
  const log = updateLog([], [ev('NOV', '2026-11-19'), ev('JAN', '2027-01-21'), ev('FEB', '2027-02-18')], NOW);
  assert.deepEqual(log.map(e => e.id), ['FEB', 'JAN', 'NOV'], 'newest first');
  assert.deepEqual(updateLog(log, [], NOW).map(e => e.id), ['JAN', 'NOV']);
});

test('a listing reused for a new date does not replace the past luncheon', () => {
  const log = updateLog([ev('A', '2026-11-19', { sponsors: ['Acme'] })], [ev('A', '2027-02-18', { topic: 'Water' })], NOW);
  assert.deepEqual(log.map(e => [e.date, e.topic, e.sponsors]), [['2027-02-18', 'Water', undefined], ['2026-11-19', 'Bridges', ['Acme']]]);
  assert.equal(calendar(log, NOW).match(/UID:A@/g).length, 1);
});

test('a listing emptied later keeps the topic, speaker and sponsors on record; a correction is taken', () => {
  const old = [ev('A', '2026-11-19', { sponsors: ['Acme'] })];
  const [e] = updateLog(old, [ev('A', '2026-11-19', { topic: '', speaker: 'Lee O., PE', abstract: [] })], NOW);
  assert.deepEqual([e.topic, e.speaker, e.abstract, e.sponsors], ['Bridges', 'Lee O., PE', ['How we build.'], ['Acme']]);
});

test('sponsors are credited after the luncheon, by name only, and kept when the Sheet no longer has them', () => {
  const log = [ev('FEB', '2027-02-18'), ev('JAN', '2027-01-21')];
  const done = creditSponsors(log, { FEB: ['Early Co'], JAN: [{ name: 'Acme', logoUrl: 'https://x.test/a.png' }, 'Beta'] }, NOW);
  assert.deepEqual(done.map(e => e.sponsors), [undefined, ['Acme', 'Beta']]);
  assert.deepEqual(creditSponsors(done, {}, NOW), done);
});

test('the page lists past luncheons only, with everything escaped', () => {
  const html = pastHtml([ev('FEB', '2027-02-18'), ev('JAN', '2027-01-21', { topic: '<b>Roads</b> & "Rails"', sponsors: ['A<i>'] }), ev('DEC', '2026-12-17', { topic: '', speaker: '', abstract: [] })], NOW);
  assert.doesNotMatch(html, /FEB|<b>Roads|A<i>/);
  assert.match(html, /Thursday, January 21, 2027[\s\S]*&lt;b&gt;Roads&lt;\/b&gt; &amp; &quot;Rails&quot;[\s\S]*Sponsored by:<\/b> A&lt;i&gt;[\s\S]*<h2>DEC Luncheon<\/h2>/);
  assert.match(pastHtml([], NOW), /will show here/);
});

test('the calendar: every luncheon, Register only for coming ones, lines of at most 75 bytes', () => {
  const cal = calendar([ev('FEB', '2027-02-18', { name: 'Señor Día; Luncheon, February — ' + 'é'.repeat(60) }), ev('JAN', '2027-01-21')], NOW);
  assert.ok(cal.split('\r\n').every(l => Buffer.byteLength(l) <= 75) && cal.endsWith('END:VCALENDAR\r\n'));
  const whole = cal.replace(/\r\n /g, '');
  assert.equal(whole.match(/BEGIN:VEVENT/g).length, 2);
  assert.match(whole, /SUMMARY:Señor Día\\; Luncheon\\, February — é{60}\r\n/);
  assert.match(whole, /DTSTART:20270218T193000Z\r\nDTEND:20270218T211500Z/);
  assert.match(whole, /DESCRIPTION:Topic: Bridges\\nSpeaker: Lee\\, PE\\nRegister: https:\/\/sq\.test\/FEB\r\n/);
  assert.doesNotMatch(whole, /sq\.test\/JAN/);
});

test('months not on Square yet are third Thursdays to save, at the usual Reno time, until the real luncheon is listed', () => {
  const log = [ev('JAN', '2027-01-21')];
  const ahead = saveTheDates([{ id: 'JAN' }, { id: 'm202702' }, { id: 'm202703' }, { id: 'm202705' }, { id: 'm202706' }, { id: 'm202707' }], log);
  assert.deepEqual(ahead.map(e => e.start), ['2027-02-18T19:30:00.000Z', '2027-03-18T18:30:00.000Z', '2027-05-20T18:30:00.000Z', '2027-06-17T18:30:00.000Z', '2027-07-15T18:30:00.000Z']);
  assert.equal(ahead[1].end, '2027-03-18T20:15:00.000Z');
  const cal = calendar(log, NOW, ahead).replace(/\r\n /g, '');
  assert.equal(cal.match(/BEGIN:VEVENT/g).length, 6);
  assert.match(cal, /UID:m202702@[\s\S]*SUMMARY:APWA Northern Nevada luncheon \(save the date\)\r\nLOCATION:Atlantis\\, Reno\r\nDESCRIPTION:The date may change\./);
  assert.doesNotMatch(cal, /undefined/);
  assert.deepEqual(saveTheDates([{ id: 'm202702' }], []), []);
});

test('the home page links to the page and the calendar, and search engines are told about the public pages', () => {
  assert.equal(read('build/template.html').match(/class="rcard[^"]*" href="luncheons\//g).length, 1, 'one card for the page');
  assert.match(read('build/template.html'), /class="rcard[^"]*" href="webcal:\/\/apwann\.org\/calendar\.ics"/, 'the calendar card subscribes directly');
  assert.match(read('build/luncheons.html'), /class="droid"[\s\S]*href="\.\.\/calendar\.ics" download/, 'Android opens the file instead');
  assert.match(read('build/luncheons.html'), /calendar\.google\.com\/calendar\/r\?cid=webcal%3A%2F%2Fapwann\.org%2Fcalendar\.ics[\s\S]*outlook\.office\.com\/calendar\/0\/addfromweb\?url=https%3A%2F%2Fapwann\.org%2Fcalendar\.ics/);
  assert.match(read('build/luncheons.html'), /webcal:\/\/apwann\.org\/calendar\.ics/);
  assert.match(read('sitemap.xml'), /apwann\.org\/luncheons\//);
  assert.match(read('robots.txt'), /Sitemap: https:\/\/apwann\.org\/sitemap\.xml/);
});
