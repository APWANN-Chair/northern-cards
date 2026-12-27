import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import {
  JOBS_JSON_URL,
  JOBS_PAGE_URL,
  REGISTER_URL_DEFAULT,
  fetchJobsJson,
  buildLuncheonCaption,
  buildJobsCaption,
  buildPromoManifest,
  buildSharePage,
  fetchEventPhoto,
  placeText,
  sharePath,
  buildCardSpecs,
  uploadToR2,
  sendDraftEmail,
} from '../social.mjs';
import {
  CARD_INPUTS,
  TENT_INPUTS,
  SOCIAL_INPUTS,
  CARD_STAMP,
  TENT_STAMP,
  SOCIAL_STAMP,
  outName,
  pdfName,
  computeHash,
  checkChrome,
} from '../needs-chrome.mjs';

test('fetchJobsJson: fetches HTTPS jobs.json array and supports { jobs } wrapper', async () => {
  const sample = [
    { id: 'J1', title: 'Civil Engineer II', agency: 'City of Reno', location: 'Reno, NV', salary: '$95k-$120k' },
    { id: 'J2', title: '', agency: 'Invalid' },
  ];
  let seenUrl = '';
  const got = await fetchJobsJson(JOBS_JSON_URL, async (url) => {
    seenUrl = url;
    return { ok: true, status: 200, json: async () => sample };
  });
  assert.equal(seenUrl, JOBS_JSON_URL);
  assert.equal(got.length, 1);
  assert.equal(got[0].title, 'Civil Engineer II');

  const wrapped = await fetchJobsJson(JOBS_JSON_URL, async () => ({
    ok: true,
    status: 200,
    json: async () => ({ jobs: [sample[0]] }),
  }));
  assert.equal(wrapped.length, 1);
});

test('fetchJobsJson: returns [] on non-HTTPS URLs, HTTP errors, network errors, or bad JSON', async () => {
  let called = false;
  for (const badUrl of [
    '../apwa-nn-jobs-board/jobs.json',
    'http://apwann.org/jobs/jobs.json',
    'file:///tmp/jobs.json',
    '',
    null,
  ]) {
    const res = await fetchJobsJson(badUrl, async () => {
      called = true;
      return { ok: true, json: async () => [] };
    });
    assert.deepEqual(res, []);
  }
  assert.equal(called, false, 'should never call fetchImpl for non-HTTPS URLs');

  assert.deepEqual(await fetchJobsJson(JOBS_JSON_URL, async () => ({ ok: false, status: 503 })), []);
  assert.deepEqual(await fetchJobsJson(JOBS_JSON_URL, async () => { throw new Error('ECONNREFUSED'); }), []);
  assert.deepEqual(await fetchJobsJson(JOBS_JSON_URL, async () => ({
    ok: true,
    json: async () => { throw new SyntaxError('Unexpected token'); },
  })), []);
});

test('buildLuncheonCaption: formats event details, speaker/topic, sponsors, register URL, and hashtags', () => {
  const event = {
    id: 'EV1',
    name: 'APWA Northern Nevada January 2027 Luncheon',
    when: 'Thu, Jan 21 · 11:30 AM – 1:15 PM',
    where: '3800 South Virginia Street, Reno, NV 89502',
    url: 'https://apwa-northern-nevada.square.site/product/jan-2027/EV1',
  };
  const details = {
    topic: 'Critical Infrastructure in the Face of Water Scarcity',
    speaker: 'Doa Ross, PE',
  };
  const caption = buildLuncheonCaption(event, details, ['Certerra', { name: 'J-U-B Engineers', logoUrl: 'https://r2.example.com/jub.png' }]);
  assert.match(caption, /APWA Northern Nevada January 2027 Luncheon/);
  assert.match(caption, /^Join us for the APWA Northern Nevada January 2027 Luncheon!/);
  assert.match(caption, /When: Thu, Jan 21/);
  assert.match(caption, /Where: Atlantis Casino Resort Spa, 3800 South Virginia Street, Reno, NV 89502/);
  assert.match(caption, /Topic: Critical Infrastructure in the Face of Water Scarcity/);
  assert.match(caption, /Speaker: Doa Ross, PE/);
  assert.match(caption, /Register: https:\/\/apwa-northern-nevada\.square\.site\/product\/jan-2027\/EV1/);
  assert.match(caption, /Thank you to our sponsors: Certerra, J-U-B Engineers/);
  assert.match(caption, /#APWA\b/);
  assert.match(caption, /#PublicWorks\b/);

  const minimal = buildLuncheonCaption({ name: 'March Luncheon' }, {}, []);
  assert.match(minimal, new RegExp(REGISTER_URL_DEFAULT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(minimal, /Topic:|Speaker:|sponsors:/);
});

test('buildJobsCaption: lists top 5 openings with total active count and jobs board URL', () => {
  const jobs = Array.from({ length: 7 }, (_, i) => ({
    id: `J${i + 1}`,
    title: `Role ${i + 1}`,
    agency: 'Washoe County',
    location: 'Reno, NV',
    salary: `$${80 + i}k`,
  }));
  const caption = buildJobsCaption(jobs, JOBS_PAGE_URL);
  assert.match(caption, /\(7 active openings\)/);
  assert.match(caption, /• Role 1 — Washoe County · Reno, NV · \$80k/);
  assert.match(caption, /• Role 5 — Washoe County · Reno, NV · \$84k/);
  assert.doesNotMatch(caption, /• Role 6/);
  assert.match(caption, /https:\/\/apwann\.org\/jobs\//);
  assert.match(caption, /#PublicWorksJobs\b/);
});

test('buildPromoManifest: produces promo.json shape with R2 URLs or local filenames', () => {
  const events = [{
    id: 'EV1',
    name: 'January Luncheon',
    when: 'Thu, Jan 21 · 11:30 AM',
    where: 'Reno, NV',
    url: 'https://apwa-northern-nevada.square.site/ev1',
  }];
  const details = [{ id: 'EV1', topic: 'Water Infrastructure', speaker: 'Doa Ross, PE' }];
  const sponsors = { EV1: ['Acme Engineering'] };
  const jobs = [{ id: 'J1', title: 'Project Engineer', agency: 'TMWA', location: 'Reno, NV' }];

  const withR2 = buildPromoManifest({
    events,
    details,
    sponsors,
    jobs,
    r2PublicBase: 'https://cdn.apwann.org/',
    updated: '2026-12-20T15:00:00.000Z',
  });
  assert.equal(withR2.updated, '2026-12-20T15:00:00.000Z');
  assert.equal(withR2.items.length, 2);
  assert.deepEqual(withR2.items[0].files, {
    wide: 'https://cdn.apwann.org/social/luncheon-EV1-wide.png',
    square: 'https://cdn.apwann.org/social/luncheon-EV1-square.png',
  });
  assert.equal(withR2.items[0].kind, 'luncheon');
  assert.equal(withR2.items[0].eventId, 'EV1');
  assert.equal(withR2.items[1].kind, 'jobs');
  assert.equal(withR2.items[1].eventId, null);
  assert.deepEqual(withR2.items[1].files, {
    wide: 'https://cdn.apwann.org/social/jobs-latest-wide.png',
    square: 'https://cdn.apwann.org/social/jobs-latest-square.png',
  });

  const localOnly = buildPromoManifest({ events, details, sponsors, jobs: [], r2PublicBase: '' });
  assert.equal(localOnly.items.length, 1);
  assert.deepEqual(localOnly.items[0].files, {
    wide: 'luncheon-EV1-wide.png',
    square: 'luncheon-EV1-square.png',
  });
});

test('checkChrome() social parity: ignores missing gitignored PNGs, checks hash + promo.json, writes GITHUB_OUTPUT', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-chrome-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (rel, data) => {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data);
  };

  const officers = [{ name: 'Ada Lovelace', slug: 'ada-lovelace', vcard: 'v' }];
  const events = [{ id: 'EV1', name: 'Jan Luncheon', start: '2027-01-21T19:30:00.000Z' }];
  write('build/officers.out.json', JSON.stringify(officers));
  write('events.json', JSON.stringify(events));
  for (const f of new Set([...CARD_INPUTS, ...TENT_INPUTS, ...SOCIAL_INPUTS])) {
    if (f === 'events.json') continue;
    write(f, 'content:' + f);
  }
  write(CARD_STAMP, computeHash(dir, CARD_INPUTS) + '\n');
  write(TENT_STAMP, computeHash(dir, TENT_INPUTS, { allowMissing: true }) + '\n');
  write(SOCIAL_STAMP, computeHash(dir, SOCIAL_INPUTS, { allowMissing: true }) + '\n');
  for (const o of officers) write(outName(o), 'png');
  for (const e of events) write('table-tents/' + pdfName(e), 'pdf');
  write('table-tents/index.html', '<html></html>\n');
  write('promo.json', '{"updated":"2026-12-20T00:00:00Z","items":[]}\n');

  // Even without build/.social-out PNGs, social must be false when hash + promo.json match
  assert.deepEqual(checkChrome(dir), { needed: false, cards: false, tents: false, social: false });

  // Modifying social.html triggers only social=true
  write('build/social.html', 'updated social template');
  assert.deepEqual(checkChrome(dir), { needed: true, cards: false, tents: false, social: true });

  // Refresh hash -> clean again
  write(SOCIAL_STAMP, computeHash(dir, SOCIAL_INPUTS, { allowMissing: true }) + '\n');
  assert.deepEqual(checkChrome(dir), { needed: false, cards: false, tents: false, social: false });

  // Removing promo.json triggers social=true
  fs.rmSync(path.join(dir, 'promo.json'));
  assert.deepEqual(checkChrome(dir), { needed: true, cards: false, tents: false, social: true });

  const ghOut = path.join(dir, 'gh-out.txt');
  const script = path.resolve(import.meta.dirname, '..', 'needs-chrome.mjs');
  execFileSync(process.execPath, [script, '--root', dir], {
    env: { ...process.env, GITHUB_OUTPUT: ghOut },
    encoding: 'utf8',
  });
  assert.equal(fs.readFileSync(ghOut, 'utf8'), 'needed=true\ncards=false\ntents=false\nsocial=true\n');
});

test('uploadToR2 and sendDraftEmail format expected requests and handle errors', async () => {
  let r2Call = null;
  await uploadToR2({
    accountId: 'acct123',
    apiToken: 'tok456',
    bucket: 'apwa-media',
    key: 'social/luncheon-EV1-wide.png',
    body: Buffer.from('pngbytes'),
    fetchImpl: async (url, opts) => {
      r2Call = { url, opts };
      return { ok: true, status: 200 };
    },
  });
  assert.equal(r2Call.url, 'https://api.cloudflare.com/client/v4/accounts/acct123/r2/buckets/apwa-media/objects/social/luncheon-EV1-wide.png');
  assert.equal(r2Call.opts.method, 'PUT');
  assert.equal(r2Call.opts.headers.Authorization, 'Bearer tok456');

  let gasCall = null;
  const draftRes = await sendDraftEmail({
    gasDraftUrl: 'https://script.google.com/macros/s/test/exec',
    draftApiKey: 'secret-key',
    to: 'social@apwanv.org',
    event: { id: 'EV1', name: 'Jan Luncheon' },
    caption: 'Ready caption',
    attachments: [{ filename: 'luncheon-EV1-wide.png', mimeType: 'image/png', data: 'AQID' }],
    fetchImpl: async (url, opts) => {
      gasCall = { url, body: JSON.parse(opts.body) };
      return { ok: true, status: 200, json: async () => ({ ok: true, draftId: 'd1', updated: false }) };
    },
  });
  assert.equal(draftRes.draftId, 'd1');
  assert.equal(gasCall.body.op, 'draft-email');
  assert.equal(gasCall.body.to, 'social@apwanv.org');
  assert.equal(gasCall.body.eventKey, 'social_EV1');
  assert.equal(gasCall.body.attachments.length, 1);
});

test('social.html template contains required branding, layouts, and PROMO_DATA placeholder', () => {
  const html = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'social.html'), 'utf8');
  assert.match(html, /\/\*PROMO_DATA\*\/\{\}/);
  assert.match(html, /#1B3A6B/);
  assert.match(html, /#0E8FB0/);
  assert.match(html, /#D9481F/);
  assert.match(html, /1200px/);
  assert.match(html, /628px/);
  assert.match(html, /1080px/);
  assert.match(html, /\.\.\/assets\/logo\.png/);
  assert.match(html, /registerQrDataUrl/);
  assert.match(html, /Northern Nevada Public Works Jobs/);
});

test('buildCardSpecs and social.html renderJobs format object salaries without [object Object]', () => {
  const jobs = [
    { id: 'J1', title: 'Civil Engineer', agency: 'City of Reno', location: 'Reno, NV', salary: { display: '$95,000 - $120,000' } },
    { id: 'J2', title: 'Project Manager', agency: 'NDOT', location: 'Carson City, NV', salary: { min: 100000, max: 130000 } },
    { id: 'J3', title: 'Inspector', agency: 'TMWA', location: 'Sparks, NV', salary: '$75k-$90k' },
  ];
  const specs = buildCardSpecs({ jobs, jobsQrDataUrl: 'data:image/png;base64,AA==' });
  assert.equal(specs.length, 1);
  assert.equal(specs[0].payload.jobs[0].salary, '$95,000 - $120,000');
  assert.equal(specs[0].payload.jobs[1].salary, '$100000–$130000');
  assert.equal(specs[0].payload.jobs[2].salary, '$75k-$90k');

  const template = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'social.html'), 'utf8');
  const js = /<script>([\s\S]*)<\/script>/.exec(template)[1].replace(
    '/*PROMO_DATA*/{}',
    JSON.stringify({ kind: 'jobs', aspect: 'wide', jobs, totalCount: 3 }),
  );
  const rootEl = { innerHTML: '' };
  vm.runInNewContext(js, {
    document: { getElementById: (id) => (id === 'root' ? rootEl : null), querySelector: () => null },
  });
  assert.doesNotMatch(rootEl.innerHTML, /\[object Object\]/);
  assert.match(rootEl.innerHTML, /\$95,000 - \$120,000/);
  assert.match(rootEl.innerHTML, /\$100000–\$130000/);
  assert.match(rootEl.innerHTML, /\$75k-\$90k/);
});

test('each luncheon has its own registration page, with the promo card as its preview', () => {
  const ev = { id: 'EV1', name: 'APWA Northern Nevada "Jan" Luncheon', start: '2027-01-21T19:30:00.000Z', when: 'Thu, Jan 21 · 11:30 AM', where: '3800 South Virginia Street, Reno, NV 89502', url: 'https://apwa-northern-nevada.square.site/ev1' };
  assert.equal(sharePath(ev), 'register/2027-01-21/');
  assert.equal(sharePath({ start: '2027-01-22T03:00:00Z' }), 'register/2027-01-21/', 'the Pacific date');
  assert.equal(placeText('3800 S. Virginia St., Reno'), 'Atlantis Casino Resort Spa, 3800 S. Virginia St., Reno');
  assert.equal(placeText('1 Main St, Sparks'), '1 Main St, Sparks');
  const page = buildSharePage(ev, { topic: 'Water' });
  assert.match(page, /og:image" content="https:\/\/apwann\.org\/social\/luncheon-EV1-wide\.png"/);
  assert.match(page, /og:title" content="Water \| APWA Northern Nevada &quot;Jan&quot; Luncheon"/);
  assert.match(page, /"https:\/\/apwa-northern-nevada\.square\.site\/ev1":'\/register\/'/);
  const m = buildPromoManifest({ events: [ev], shareVersion: 'abc123' });
  assert.match(m.items[0].caption, /Register: https:\/\/apwann\.org\/register\/2027-01-21\/\?v=abc123/);
});

test('fetchEventPhoto reads the Square page picture and gives up quietly', async () => {
  const ok = async (u) => (u.endsWith('.jpeg')
    ? new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } })
    : new Response('<meta property="og:image" content="https://cdn.test/a.jpeg" />'));
  assert.equal(await fetchEventPhoto('https://sq.test/ev1', ok), 'data:image/jpeg;base64,AQID');
  assert.equal(await fetchEventPhoto('https://sq.test/ev1', async () => { throw new Error('down'); }), '');
  assert.equal(await fetchEventPhoto('', ok), '');
});
