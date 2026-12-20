// Makes a printable, fold-in-half table tent PDF for each upcoming event (table-tents/*.pdf),
// plus table-tents/index.html listing them, and checks every QR code on the tent scans.
// Skips the work when events and the design haven't changed. Use --force to rebuild anyway.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer';
import { decode } from './qr.mjs';
import { normalizeSponsorItem } from './sponsors.mjs';
import { TENT_INPUTS, TENT_STAMP, TENT_TARGET, computeHash, pdfName, targetNeedsRun } from './needs-chrome.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const P = p => path.join(ROOT, p);
const force = process.argv.includes('--force');
if (!targetNeedsRun(ROOT, { ...TENT_TARGET, force })) { console.log('table tents are up to date'); process.exit(0); }
const events = JSON.parse(fs.readFileSync(P(TENT_TARGET.manifest), 'utf8'));
const SPONSORS = fs.existsSync(P('sponsors.json')) ? JSON.parse(fs.readFileSync(P('sponsors.json'), 'utf8')) : {};   // from sponsors.mjs
const digest = computeHash(ROOT, TENT_INPUTS, { allowMissing: true });
const stamp = P(TENT_STAMP);

fs.mkdirSync(P('table-tents'), { recursive: true });
const want = [
  decode(fs.readFileSync(P('Register_QR_NorthernBranch.png'))),
  decode(fs.readFileSync(P('APWA_Northern_Nevada_QR.png'))),
  decode(fs.readFileSync(P('Sponsor_QR_NorthernBranch.png'))),
  decode(fs.readFileSync(P('Feedback_QR_NorthernBranch.png'))),
];
if (want.some(w => !w)) throw new Error('could not read one of the QR source images');
const json = v => JSON.stringify(v).replace(/</g, '\\x3c');
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox', '--allow-file-access-from-files'] });
let failed = 0;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 816, height: 1056, deviceScaleFactor: 2 });
  for (const e of events) {
    const eventSponsors = (Array.isArray(SPONSORS[e.id]) ? SPONSORS[e.id] : []).map(normalizeSponsorItem).filter(Boolean);
    fs.writeFileSync(P('build/tent.out.html'), fs.readFileSync(P('build/tent.html'), 'utf8').replace('/*EVENT*/{}', () => json({ ...e, sponsors: eventSponsors })));
    await page.goto('about:blank');
    await page.goto(pathToFileURL(P('build/tent.out.html')).href, { waitUntil: 'networkidle0' });
    await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map(i => i.decode().catch(() => {}))); });
    const rects = await page.$$eval('.bottom .tile', ts => ts.map(t => { const r = t.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
    const got = [];
    for (const [i, r] of rects.entries()) {
      let text = null;
      for (const pad of [10, 20, 4, 30]) {
        text = decode(Buffer.from(await page.screenshot({ clip: { x: r.x - pad, y: r.y - pad, width: r.w + 2 * pad, height: r.h + 2 * pad } })));
        if (text) break;
      }
      got.push(text === want[i] ? 'ok' : (text ? 'WRONG' : 'unreadable'));
    }
    const ok = got.length === want.length && got.every(g => g === 'ok');
    if (!ok) { failed++; console.log('FAIL ' + pdfName(e) + ' ' + got.join(' ')); continue; }
    await page.pdf({ path: P('table-tents/' + pdfName(e)), format: 'Letter', printBackground: true, margin: { top: 0, right: 0, bottom: 0, left: 0 } });
    console.log('ok   table-tents/' + pdfName(e));
  }
} finally { await browser.close(); }
fs.rmSync(P('build/tent.out.html'), { force: true });
const keep = new Set(events.map(pdfName));
for (const f of fs.readdirSync(P('table-tents'))) if (f.endsWith('.pdf') && !keep.has(f)) { fs.unlinkSync(P('table-tents/' + f)); console.log('removed table-tents/' + f); }
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
fs.writeFileSync(P('table-tents/index.html'), '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Table tents · APWA Northern Branch</title>' +
  '<style>body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;max-width:640px;margin:32px auto;padding:0 16px;color:#14233F}a{color:#1B3A6B;font-weight:600}li{margin:10px 0}p{color:#5A6882}</style></head><body>' +
  '<h1>Luncheon table tents</h1><p>Print on letter paper (actual size, both halves on one side), fold along the dashed line, and stand on the tables. They update by themselves when events change on Square Online.</p><ul>' +
  (events.length ? events.map(e => '<li><a href="' + esc(pdfName(e)) + '">' + esc(e.name) + '</a><br><span>' + esc(e.when) + '</span></li>').join('') : '<li>No upcoming events listed.</li>') +
  '</ul></body></html>\n');
if (failed) { console.error(failed + ' table tent(s) have a QR code that did not scan'); process.exit(1); }
fs.writeFileSync(stamp, digest + '\n');
console.log('table tents done');
