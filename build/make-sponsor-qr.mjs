// Makes Sponsor_QR_NorthernBranch.png: the red "Sponsor a luncheon" QR code. It opens the sponsor page on the
// cards site (sponsor/), whose form logs the inquiry on the Sponsors tab and emails the sponsor contact.
// The page address never changes, so this image does not need to be remade when the sponsor contact changes.
// Run once if the design should change: node make-sponsor-qr.mjs
import fs from 'node:fs';
import path from 'node:path';
import QRCode from 'qrcode';
import { PNG } from 'pngjs';
import jsQR from 'jsqr';

const ROOT = path.resolve(import.meta.dirname, '..');
const URL_ = 'https://apwann-chair.github.io/northern-cards/sponsor/';
const GREEN = [190, 30, 45];           // the red of the original sponsor code
const OUT = path.join(ROOT, 'Sponsor_QR_NorthernBranch.png');

const qr = QRCode.create(URL_, { errorCorrectionLevel: 'H' });
const n = qr.modules.size, quiet = 4, mod = Math.floor(2034 / (n + 2 * quiet));
const size = mod * (n + 2 * quiet);
const img = new PNG({ width: size, height: size });
const set = (x, y, [r, g, b]) => { const i = (y * size + x) * 4; img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = 255; };
for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) set(x, y, [255, 255, 255]);
for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.modules.get(r, c))
  for (let y = 0; y < mod; y++) for (let x = 0; x < mod; x++) set((c + quiet) * mod + x, (r + quiet) * mod + y, GREEN);

// Center badge: the "APWA Northern Branch" logo (assets/qr-badge.png, cut from the original 2034px sponsor code), on a white rounded box.
const src = PNG.sync.read(fs.readFileSync(path.join(ROOT, 'assets', 'qr-badge.png')));
const L = { x: 0, y: 0, w: src.width, h: src.height };
const scale = size / 2034;                               // badge pixels were sized for a 2034px code
const BADGE = +(process.env.BADGE || 1);            // badge size relative to the sponsor code's badge
const lw = Math.round(L.w * scale * BADGE), lh = Math.round(L.h * scale * BADGE);
const pad = Math.round(28 * scale * BADGE), rad = Math.round(55 * scale * BADGE);
const bw = lw + 2 * pad, bh = lh + 2 * pad, bx = Math.round((size - bw) / 2), by = Math.round((size - bh) / 2);
for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
  const dx = Math.max(rad - x, x - (bw - 1 - rad), 0), dy = Math.max(rad - y, y - (bh - 1 - rad), 0);
  if (dx * dx + dy * dy <= rad * rad) set(bx + x, by + y, [255, 255, 255]);
}
for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) {
  const sx = L.x + Math.min(L.w - 1, Math.floor(x / (scale * BADGE))), sy = L.y + Math.min(L.h - 1, Math.floor(y / (scale * BADGE)));
  const s = (sy * src.width + sx) * 4;
  set(bx + pad + x, by + pad + y, [src.data[s], src.data[s + 1], src.data[s + 2]]);
}
const buf = PNG.sync.write(img);
// Check it scans at several sizes, the way a phone would see it.
for (const s of [1, 2, 4, 8]) {
  const W = Math.floor(size / s), c = new Uint8ClampedArray(W * W * 4);
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) { const a = ((y * s) * size + x * s) * 4, t = (y * W + x) * 4; c[t] = img.data[a]; c[t + 1] = img.data[a + 1]; c[t + 2] = img.data[a + 2]; c[t + 3] = 255; }
  const r = jsQR(c, W, W);
  if (!r || r.data !== URL_) throw new Error('the new QR code did not scan at 1/' + s + ' size');
}
fs.writeFileSync(OUT, buf);
console.log('wrote', path.basename(OUT), size + 'x' + size, 'modules', n, 'module px', mod, 'badge', bw + 'x' + bh);
