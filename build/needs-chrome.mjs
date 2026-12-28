// Checks whether render.mjs, tents.mjs, or social.mjs need to run (and launch Chrome).
// Uses the exact same inputs, SHA-256 hashes, and output file checks as render.mjs, tents.mjs, and social.mjs,
// without importing Puppeteer or launching a browser. Use --force to report needed=true anyway,
// and --root <dir> to inspect an alternate directory.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');

export const outName = o => 'APWA_Card_' + o.name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') + '.png';
export const day = iso => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date(iso));
export const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
export const pdfName = e => day(e.start) + '-' + slug(e.name) + '.pdf';

export const CARD_INPUTS = [
  'build/card-image.out.html',
  'build/render.mjs',
  'build/qr.mjs',
  'assets/logo.png',
  'APWA_Northern_Nevada_QR.png',
  'Sponsor_QR_NorthernBranch.png',
];
export const TENT_INPUTS = [
  'events.json',
  'sponsors.json',
  'build/tent.html',
  'build/tents.mjs',
  'build/qr.mjs',
  'assets/logo.png',
  'APWA_Northern_Nevada_QR.png',
  'Sponsor_QR_NorthernBranch.png',
  'Register_QR_NorthernBranch.png',
  'Feedback_QR_NorthernBranch.png',
];
export const SOCIAL_INPUTS = [
  'events.json',
  'event-details.json',
  'sponsors.json',
  'build/social.html',
  'build/social.mjs',
  'build/place.mjs',
  'assets/logo.png',
  'Register_QR_NorthernBranch.png',
];

export const CARD_STAMP = 'build/render.hash';
export const TENT_STAMP = 'build/tents.hash';
export const SOCIAL_STAMP = 'build/social.hash';

export const CARD_TARGET = {
  manifest: 'build/officers.out.json',
  inputs: CARD_INPUTS,
  stamp: CARD_STAMP,
  outPath: outName,
  allowMissingInputs: false,
};

export const TENT_TARGET = {
  manifest: 'events.json',
  inputs: TENT_INPUTS,
  stamp: TENT_STAMP,
  outPath: e => 'table-tents/' + pdfName(e),
  extraOutputs: ['table-tents/index.html'],
  allowMissingInputs: true,
};

export const SOCIAL_TARGET = {
  manifest: 'events.json',
  inputs: SOCIAL_INPUTS,
  stamp: SOCIAL_STAMP,
  outPath: null,
  extraOutputs: ['promo.json'],
  allowMissingInputs: true,
};

export function computeHash(root, inputs, { allowMissing = false } = {}) {
  const hash = crypto.createHash('sha256');
  for (const f of inputs) {
    const fp = path.join(root, f);
    if (!fs.existsSync(fp)) {
      if (allowMissing) continue;
      throw new Error(`Missing required input file: ${f}`);
    }
    hash.update(fs.readFileSync(fp));
  }
  return hash.digest('hex');
}

export function targetNeedsRun(root, { manifest, inputs, stamp, outPath, extraOutputs = [], allowMissingInputs = false, force = false }) {
  if (force) return true;
  const P = p => path.join(root, p);
  const manifestPath = P(manifest);
  if (!fs.existsSync(manifestPath)) return true;
  let items;
  try {
    items = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return true;
  }
  if (!Array.isArray(items)) return true;
  let digest;
  try {
    digest = computeHash(root, inputs, { allowMissing: allowMissingInputs });
  } catch {
    return true;
  }
  const stampPath = P(stamp);
  const have = fs.existsSync(stampPath) ? fs.readFileSync(stampPath, 'utf8').trim() : '';
  if (have !== digest) return true;
  try {
    const missingItem = outPath ? items.some(item => !fs.existsSync(P(outPath(item)))) : false;
    const missingExtra = extraOutputs.some(out => !fs.existsSync(P(out)));
    return missingItem || missingExtra;
  } catch {
    return true;
  }
}

export function checkChrome(root = ROOT, { force = false } = {}) {
  const cards = targetNeedsRun(root, { ...CARD_TARGET, force });
  const tents = targetNeedsRun(root, { ...TENT_TARGET, force });
  const social = targetNeedsRun(root, { ...SOCIAL_TARGET, force });
  return { needed: cards || tents || social, cards, tents, social };
}

function parseArgs(argv) {
  const force = argv.includes('--force');
  let root = ROOT;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root') {
      if (i + 1 >= argv.length || !argv[i + 1]) throw new Error('--root requires a directory path');
      root = path.resolve(argv[++i]);
    } else if (argv[i].startsWith('--root=')) {
      const val = argv[i].slice('--root='.length);
      if (!val) throw new Error('--root requires a directory path');
      root = path.resolve(val);
    }
  }
  return { root, force };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { root, force } = parseArgs(process.argv.slice(2));
  const res = checkChrome(root, { force });
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `needed=${res.needed}\ncards=${res.cards}\ntents=${res.tents}\nsocial=${res.social}\n`);
  }
  console.log(`needs-chrome: needed=${res.needed} cards=${res.cards} tents=${res.tents} social=${res.social}${force ? ' (forced)' : ''}`);
}
