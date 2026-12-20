// Renders the backup card images (APWA_Card_First_Last.png) and checks that every QR code in them scans.
// Skips the work when nothing that affects the images has changed. Use --force to render anyway.
// Run after build.mjs. Locally, set CHROME_PATH to a Chrome or Edge executable.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer';
import { decode } from './qr.mjs';
import { CARD_INPUTS, CARD_STAMP, CARD_TARGET, computeHash, outName, targetNeedsRun } from './needs-chrome.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const P = p => path.join(ROOT, p);
const force = process.argv.includes('--force');
if (!targetNeedsRun(ROOT, { ...CARD_TARGET, force })) { console.log('card images are up to date'); process.exit(0); }
const officers = JSON.parse(fs.readFileSync(P(CARD_TARGET.manifest), 'utf8'));
const digest = computeHash(ROOT, CARD_INPUTS);
const stamp = P(CARD_STAMP);

const listserv = decode(fs.readFileSync(P('APWA_Northern_Nevada_QR.png')));
const sponsor = decode(fs.readFileSync(P('Sponsor_QR_NorthernBranch.png')));
if (!listserv || !sponsor) throw new Error('could not read the listserv or sponsor QR source image');

const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox', '--allow-file-access-from-files'] });
let failed = 0;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 540, height: 960, deviceScaleFactor: 2 });
  const url = pathToFileURL(P('build/card-image.out.html')).href;
  for (const o of officers) {
    await page.goto('about:blank');
    await page.goto(url + '#' + o.slug, { waitUntil: 'networkidle0' });
    await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map(i => i.decode().catch(() => {}))); });
    const file = outName(o);
    await page.screenshot({ path: P(file) });
    const rects = await page.$$eval('.tile', ts => ts.map(t => { const r = t.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
    const want = [o.vcard, listserv, sponsor];
    const got = [];
    for (const [i, r] of rects.entries()) {
      let text = null;
      for (const pad of [10, 20, 4, 30]) {
        const buf = await page.screenshot({ clip: { x: r.x - pad, y: r.y - pad, width: r.w + 2 * pad, height: r.h + 2 * pad } });
        text = decode(Buffer.from(buf));
        if (text) break;
      }
      got.push(text === want[i] ? 'ok' : (text ? 'WRONG' : 'unreadable'));
    }
    const ok = got.length === 3 && got.every(g => g === 'ok');
    if (!ok) failed++;
    console.log((ok ? 'ok   ' : 'FAIL ') + file + '  contact:' + got[0] + ' listserv:' + got[1] + ' sponsor:' + got[2]);
  }
} finally { await browser.close(); }
const keep = new Set(officers.map(outName));
for (const f of fs.readdirSync(ROOT)) if (/^APWA_Card_.*\.png$/.test(f) && !keep.has(f)) { fs.unlinkSync(P(f)); console.log('removed', f); }
if (failed) { console.error(failed + ' card image(s) have a QR code that did not scan'); process.exit(1); }
fs.writeFileSync(stamp, digest + '\n');
console.log('card images done');
