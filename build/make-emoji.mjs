// Makes assets/emoji/: list.json (every standard emoji with words to find it by) and a small moving copy of each one Google has animated.
// The Icons button on the board's Email tab reads both, and the headline maker reads the list. Run once if Google adds more:
//   npm install --no-save sharp && node make-emoji.mjs [folder to keep the downloads in]
// Moving pictures: Noto Animated Emoji by Google, CC BY 4.0, made smaller here (assets/emoji/CREDIT.txt).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const OUT = path.resolve(import.meta.dirname, '..', 'assets', 'emoji');
const KEEP = process.argv[2] || path.join(os.tmpdir(), 'noto-gifs');
const PX = 80, STEP = 100, PLAY = 5000;   // twice the 40 px it is shown at; milliseconds a frame; milliseconds before it rests
const NEWEST = 15.1;   // newer ones show as an empty box on many phones
fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(KEEP, { recursive: true });
const get = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(r.status + ' ' + url); return r; };
const bare = (s) => s.replaceAll(String.fromCharCode(0xFE0F), '');
const text = (code) => String.fromCodePoint(...code.split('_').map((c) => parseInt(c, 16)));

const CLDR = 'https://raw.githubusercontent.com/unicode-org/cldr-json/main/cldr-json/';
const words = {
  ...(await (await get(CLDR + 'cldr-annotations-derived-full/annotationsDerived/en/annotations.json')).json()).annotationsDerived.annotations,
  ...(await (await get(CLDR + 'cldr-annotations-full/annotations/en/annotations.json')).json()).annotations.annotations,
};
const moving = new Map((await (await get('https://googlefonts.github.io/noto-emoji-animation/data/api.json')).json()).icons
  .map((i) => i.codepoint).filter((c) => !/1f3f[b-f]/.test(c)).map((c) => [bare(text(c)), c]));

const picks = new Map(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'icons.json'), 'utf8')).map((i) => [bare(i[0]), i[1]]));
const groups = [], done = new Set();
for (const line of (await (await get('https://unicode.org/Public/emoji/latest/emoji-test.txt')).text()).split('\n')) {
  const g = /^# group: (.+)/.exec(line);
  if (g) { groups.push([g[1].trim(), []]); continue; }
  const m = /^([0-9A-F ]+?)\s*; fully-qualified\s*# \S+ E([\d.]+) (.+)/.exec(line);
  if (!m || Number(m[2]) > NEWEST || /1F3F[B-F]/.test(m[1])) continue;
  const code = m[1].trim(), ch = String.fromCodePoint(...code.split(' ').map((c) => parseInt(c, 16)));
  if (/^1F1/.test(code) || /E007F/.test(code)) continue;   // country and region flags: Windows shows letters instead
  const list = [...new Set([m[3].trim(), ...(picks.get(bare(ch)) || '').split(' '), ...(words[bare(ch)]?.default || [])].join(' ').toLowerCase().replace(/[^a-z0-9' -]/g, ' ').split(/\s+/).filter((w) => w && !['of', 'with', 'the', 'and'].includes(w)))].join(' ');
  const entry = [ch, m[3].trim(), list];
  if (moving.has(bare(ch))) entry.push(moving.get(bare(ch)));
  groups.at(-1)[1].push(entry); done.add(bare(ch));
}
const todo = [...moving].filter(([ch]) => done.has(ch)).map(([, c]) => c);

// For these the best match was a worse picture (checked by eye), so they start where Google starts them.
const AS_IS = new Set(('2648 2649 264a 264b 264c 264d 264e 264f 2650 2651 2652 2653 26ce 1f440 1f480 1f3b1 1f30d 1f30e 1f30f 1f31d 1f345 1f424 1f425 1f994 1f916 1f984 1f429 1fa85 1f6f9 1f32e 1f981 1facf 1f9ad 1f412').split(' '));
let total = 0, turned = 0;
const missing = [];
async function shrink(code) {
  const kept = path.join(KEEP, code + '.gif');
  if (!fs.existsSync(kept)) {
    const r = await fetch('https://fonts.gstatic.com/s/e/notoemoji/latest/' + code + '/512.gif');
    if (r.status === 404) { missing.push(code); return; }   // listed, but Google has no picture for it
    if (!r.ok) throw new Error(r.status + ' ' + code);
    fs.writeFileSync(kept, Buffer.from(await r.arrayBuffer()));
  }
  const { delay = [] } = await sharp(kept, { animated: true }).metadata();
  const { data, info } = await sharp(kept, { animated: true }).resize({ width: PX, height: PX, fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const size = info.width * PX * 4, n = data.length / size;
  const all = Array.from({ length: n }, (_, i) => data.subarray(i * size, (i + 1) * size));
  // Fewer frames: the one showing at each step.
  const ends = []; let t = 0; for (let i = 0; i < n; i++) ends.push(t += delay[i] || 100);
  let shots = Array.from({ length: Math.max(1, Math.round(t / STEP)) }, (_, k) => all[Math.max(0, ends.findIndex((e) => e > k * STEP))]);
  // Mail apps that don't animate show the first frame, so start on the one most like the ordinary emoji. The movement is a loop, so it can start anywhere.
  const still = path.join(KEEP, code + '.png');
  if (!fs.existsSync(still)) {
    const r = await fetch('https://raw.githubusercontent.com/googlefonts/noto-emoji/main/png/128/emoji_u' + code.split('_').filter((c) => c !== 'fe0f').map((c) => c.padStart(4, '0')).join('_') + '.png');
    if (r.ok) fs.writeFileSync(still, Buffer.from(await r.arrayBuffer())); else console.log('no still picture', code);
  }
  const like = fs.existsSync(still) ? await sharp(still).resize(PX, PX, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).ensureAlpha().raw().toBuffer() : null;
  const far = shots.map((f) => { let s = 0; for (let i = 0; i < f.length; i += 4) for (let k = 0; k < 3; k++) s += Math.abs((like ? 255 + (like[i + k] - 255) * like[i + 3] / 255 : 255) - (255 + (f[i + k] - 255) * f[i + 3] / 255)); return like ? s : -s; });
  const at = far.indexOf(Math.min(...far));
  if (at && !AS_IS.has(code)) { shots = [...shots.slice(at), ...shots.slice(0, at)]; turned++; }
  const plays = Math.max(1, Math.floor(PLAY / (shots.length * STEP)));
  const gif = await sharp(Buffer.concat(shots), { raw: { width: info.width, height: PX * shots.length, channels: 4, pageHeight: PX } })
    .gif({ loop: plays, delay: shots.map(() => STEP), colours: 32, dither: 0, effort: 8, interFrameMaxError: 12, interPaletteMaxError: 20 }).toBuffer();
  fs.writeFileSync(path.join(OUT, code + '.gif'), gif); total += gif.length;
}
const queue = [...todo];
await Promise.all(Array.from({ length: 8 }, async () => { for (let c; (c = queue.shift());) await shrink(c); }));

for (const [, list] of groups) for (const e of list) if (missing.includes(e[3])) e.pop();
fs.writeFileSync(path.join(OUT, 'list.json'), '[\n' + groups.filter((g) => g[1].length).map((g) => '[' + JSON.stringify(g[0]) + ',[\n' + g[1].map((e) => JSON.stringify(e)).join(',\n') + '\n]]').join(',\n') + '\n]\n');
fs.writeFileSync(path.join(OUT, 'CREDIT.txt'), 'Moving emoji: Noto Animated Emoji by Google\nhttps://googlefonts.github.io/noto-emoji-animation/\nLicensed under CC BY 4.0: https://creativecommons.org/licenses/by/4.0/\nChanged here: smaller, fewer frames and colors, and they stop after about five seconds.\n');
console.log(done.size + ' emoji, ' + (todo.length - missing.length) + ' moving, ' + (total / 1048576).toFixed(1) + ' MB, ' + turned + ' started later');
