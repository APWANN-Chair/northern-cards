// Makes assets/gifs/*.gif: the chapter's own animated pictures, offered by the GIF button on the board's Email tab.
// Drawn here, so nothing is borrowed. Each stops within about 5 seconds and its first frame stands on its own.
// Run once if a picture should change: node make-gifs.mjs (CHROME=path to use a browser that is already installed).
// A new name also goes in EMAIL_GIFS in worker/src/email-composer.js and ED_GIFS in board/email.js.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer';

const OUT = path.resolve(import.meta.dirname, '..', 'assets', 'gifs');
fs.mkdirSync(OUT, { recursive: true });
const browser = await puppeteer.launch({ headless: true, ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });
const page = await browser.newPage();
await page.evaluateOnNewDocument(() => { window.__RT_DEBUG = true; });   // the headline maker's GIF encoder
await page.goto(pathToFileURL(path.join(import.meta.dirname, 'fancy.html')).href, { waitUntil: 'networkidle2' });
await page.evaluate(() => document.fonts.load('italic 800 40px "Barlow Condensed"'));

const made = await page.evaluate(() => {
  const NAVY = '#1B3A6B', TEAL = '#0E8FB0', ORANGE = '#E8632B', DARK = '#2B3443', GRAY = '#C3CAD6', TAU = Math.PI * 2;
  const box = (g, x, y, w, h, r, c) => { g.fillStyle = c; g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); };
  const dot = (g, x, y, r, c) => { g.fillStyle = c; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); };
  const poly = (g, c, ...p) => { g.fillStyle = c; g.beginPath(); p.forEach(([x, y]) => g.lineTo(x, y)); g.closePath(); g.fill(); };
  const seeded = (s) => () => (s = (s * 16807) % 2147483647) / 2147483647;
  const band = (g, w, h) => { box(g, 0, 0, w, h, 8, NAVY); g.beginPath(); g.roundRect(0, 0, w, h, 8); g.clip(); };
  const wheel = (g, x, y, turn) => { dot(g, x, y, 9, DARK); dot(g, x, y, 4.5, GRAY); g.strokeStyle = DARK; g.lineWidth = 1.5; for (let i = 0; i < 3; i++) { const a = turn + i * TAU / 6; g.beginPath(); g.moveTo(x - 4 * Math.cos(a), y - 4 * Math.sin(a)); g.lineTo(x + 4 * Math.cos(a), y + 4 * Math.sin(a)); g.stroke(); } };
  // name: [width, height, frames, hundredths of a second a frame, times played, scale, draw(g, t)]
  const GIFS = {
    barricade: [120, 120, 2, 50, 5, 2, (g, t) => {
      box(g, 22, 44, 7, 70, 2, DARK); box(g, 91, 44, 7, 70, 2, DARK); box(g, 12, 110, 27, 6, 2, DARK); box(g, 81, 110, 27, 6, 2, DARK);
      for (const y of [46, 76]) { g.save(); g.beginPath(); g.roundRect(8, y, 104, 20, 3); g.clip(); g.fillStyle = '#fff'; g.fillRect(8, y, 104, 20); for (let x = -10; x < 130; x += 28) poly(g, ORANGE, [x, y + 20], [x + 14, y + 20], [x + 28, y], [x + 14, y]); g.restore(); g.strokeStyle = DARK; g.lineWidth = 1.5; g.beginPath(); g.roundRect(8, y, 104, 20, 3); g.stroke(); }
      const on = t < 0.5;
      for (const x of [25, 95]) { if (on) { dot(g, x, 27, 22, '#FFF3CF'); dot(g, x, 27, 17, '#FFE08A'); } box(g, x - 8, 37, 16, 8, 2, DARK); dot(g, x, 27, 11, on ? '#FFB400' : '#B98A2E'); dot(g, x - 3, 24, 3.5, on ? '#FFF6DC' : '#D8B568'); }
    }],
    cone: [120, 120, 20, 6, 4, 2, (g, t) => {
      const up = t < 0.6 ? Math.sin(Math.PI * t / 0.6) : 0, s = t > 0.6 && t < 0.8 ? 1 - 0.12 * Math.sin(Math.PI * (t - 0.6) / 0.2) : 1;
      g.fillStyle = '#E3E8F0'; g.beginPath(); g.ellipse(60, 113, 40 - 14 * up, 4, 0, 0, TAU); g.fill();
      g.translate(60, 112 - 26 * up); g.scale(2 - s, s);
      box(g, -38, -10, 76, 10, 3, '#C94F1C'); poly(g, ORANGE, [-26, -10], [26, -10], [6, -82], [-6, -82]);
      poly(g, '#fff', [-20.4, -30], [20.4, -30], [15.5, -47.5], [-15.5, -47.5]); poly(g, '#fff', [-12, -60], [12, -60], [9, -71], [-9, -71]);
    }],
    water: [120, 120, 24, 6, 3, 2, (g, t) => {
      const fall = t < 0.45 ? 0 : Math.min(1, (t - 0.45) / 0.2), back = Math.max(0, (t - 0.8) / 0.2), y = 48 + 5 * Math.sin(TAU * Math.min(t, 0.45) / 0.45) + 48 * fall * fall;
      for (const d of [0, 0.12]) { const p = (t - 0.62 - d) / 0.36; if (p > 0 && p < 1) { g.globalAlpha = 1 - p; g.strokeStyle = TEAL; g.lineWidth = 3; g.beginPath(); g.ellipse(60, 104, 10 + 40 * p, 3 + 9 * p, 0, 0, TAU); g.stroke(); g.globalAlpha = 1; } }
      const drop = (cy, k) => { g.save(); g.translate(60, cy); g.scale(k, k); g.fillStyle = TEAL; g.beginPath(); g.moveTo(0, -40); g.bezierCurveTo(8, -22, 25, -8, 25, 10); g.arc(0, 10, 25, 0, Math.PI); g.bezierCurveTo(-25, -8, -8, -22, 0, -40); g.fill(); g.fillStyle = '#BFE9F4'; g.beginPath(); g.ellipse(-10, 12, 4.5, 9, 0.35, 0, TAU); g.fill(); g.restore(); };
      if (fall < 1) drop(y, 1 - 0.75 * Math.max(0, fall - 0.5) * 2); else if (back > 0) drop(48, back);
    }],
    register: [240, 64, 16, 6, 5, 2, (g, t) => {
      box(g, 2, 4, 236, 56, 12, '#D9481F'); g.fillStyle = '#fff'; g.font = 'italic 800 36px "Barlow Condensed","Arial Narrow",Arial,sans-serif'; g.textBaseline = 'middle'; g.fillText('Register', 28, 34);
      const x = 164 + 12 * Math.abs(Math.sin(Math.PI * t)); g.strokeStyle = '#fff'; g.lineWidth = 6; g.lineCap = g.lineJoin = 'round';
      g.beginPath(); g.moveTo(x, 32); g.lineTo(x + 42, 32); g.moveTo(x + 27, 18); g.lineTo(x + 42, 32); g.lineTo(x + 27, 46); g.stroke();
    }],
    'truck-line': [592, 80, 60, 7, 1, 1.5, (g, t) => {
      box(g, 0, 68, 592, 6, 3, DARK); g.fillStyle = '#FFC94A'; for (let x = 12; x < 580; x += 40) g.fillRect(x, 70, 20, 2);
      const span = 592 + 130, x = ((243 + 65 + t * span) % span) - 118, turn = x / 9, bump = Math.sin(t * TAU * 12) * 0.7;
      g.translate(x, bump);
      box(g, 6, 50, 100, 7, 2, DARK); poly(g, ORANGE, [0, 18], [70, 18], [66, 50], [10, 50]); g.fillStyle = '#C94F1C'; for (const a of [18, 32, 46]) g.fillRect(a, 24, 4, 22);
      g.fillStyle = '#8A6B4A'; g.beginPath(); g.moveTo(5, 18); g.quadraticCurveTo(22, 2, 38, 9); g.quadraticCurveTo(54, 4, 66, 18); g.fill();
      poly(g, NAVY, [73, 20], [94, 20], [102, 36], [110, 38], [110, 54], [73, 54]); poly(g, '#CFE9F5', [80, 25], [91, 25], [97, 36], [80, 36]); box(g, 106, 44, 5, 5, 1, '#FFE08A');
      for (const w of [22, 42, 92]) wheel(g, w, 59 - bump, turn);
    }],
    'road-line': [592, 24, 12, 7, 5, 1.5, (g, t) => { box(g, 0, 0, 592, 24, 6, DARK); g.save(); g.beginPath(); g.roundRect(0, 0, 592, 24, 6); g.clip(); g.fillStyle = '#fff'; g.fillRect(0, 3, 592, 1.5); g.fillRect(0, 19.5, 592, 1.5); g.fillStyle = '#FFC94A'; for (let x = -74 + 74 * t; x < 592; x += 74) g.fillRect(x + 17, 10, 40, 4); g.restore(); }],
    'confetti-line': [592, 40, 30, 7, 2, 1.5, (g, t) => { band(g, 592, 40); const r = seeded(11); for (let i = 0; i < 70; i++) { const x = r() * 592, y = ((r() + t) % 1) * 56 - 8, a = TAU * (r() + t); g.save(); g.translate(x, y); g.rotate(a); g.fillStyle = ['#FFFFFF', '#7FDDF2', '#FF9A6B', '#FFD54A', '#6FD39A'][i % 5]; g.fillRect(-5, -2.5, 10, 5); g.restore(); } }],
    'snow-line': [592, 40, 30, 8, 2, 1.5, (g, t) => { band(g, 592, 40); const r = seeded(5); for (let i = 0; i < 60; i++) { const x = r() * 592, y = ((r() + t) % 1) * 50 - 5, z = 1.2 + r() * 2.6; dot(g, x + 5 * Math.sin(TAU * (t + r())), y, z, i % 3 ? '#FFFFFF' : '#BFE9F4'); } }],
  };
  return Object.entries(GIFS).map(([name, [w, h, n, delay, plays, k, draw]]) => {
    const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
    const g = c.getContext('2d', { willReadFrequently: true }), shots = [], seen = new Map(), near = new Map();
    for (let i = 0; i < n; i++) { g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.save(); g.scale(k, k); draw(g, i / n); g.restore(); shots.push(g.getImageData(0, 0, c.width, c.height).data); }
    for (const d of shots) for (let j = 0; j < d.length; j += 4) { const q = (d[j] >> 4) << 8 | (d[j + 1] >> 4) << 4 | d[j + 2] >> 4, e = seen.get(q) || [0, 0, 0, 0]; e[0]++; e[1] += d[j]; e[2] += d[j + 1]; e[3] += d[j + 2]; seen.set(q, e); }
    const cols = [...seen.values()].sort((a, b) => b[0] - a[0]).slice(0, 128).map((e) => [1, 2, 3].map((i) => Math.round(e[i] / e[0]))), pal = new Uint8Array(768);
    cols.forEach((v, i) => pal.set(v, i * 3));
    const frames = shots.map((d) => Uint8Array.from({ length: d.length / 4 }, (_, i) => { const j = i * 4, q = d[j] << 16 | d[j + 1] << 8 | d[j + 2]; if (!near.has(q)) { let best = 1e9, v = 0; cols.forEach((p, m) => { const s = (p[0] - d[j]) ** 2 + (p[1] - d[j + 1]) ** 2 + (p[2] - d[j + 2]) ** 2; if (s < best) { best = s; v = m; } }); near.set(q, v); } return near.get(q); }));
    let s = ''; for (const b of window.__rt.encodeGif(c.width, c.height, pal, frames, delay, plays)) s += String.fromCharCode(b);
    return [name, btoa(s)];
  });
});
for (const [name, data] of made) { fs.writeFileSync(path.join(OUT, name + '.gif'), Buffer.from(data, 'base64')); console.log(name, Math.round(data.length * 0.75 / 1024) + ' KB'); }
await browser.close();
