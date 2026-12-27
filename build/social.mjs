// Generates social promo PNGs (1200x628 wide and 1080x1080 square) for upcoming luncheons and Northern Nevada
// public works job openings into social/ (published at apwann.org/social/), writes promo.json metadata, optionally
// uploads PNGs to Cloudflare R2, and optionally creates/updates a Gmail draft for the Chapter social contact.
// Hash-gated via SOCIAL_TARGET and SOCIAL_STAMP from needs-chrome.mjs. Use --force to rebuild anyway.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer';
import QRCode from 'qrcode';
import { SOCIAL_INPUTS, SOCIAL_STAMP, SOCIAL_TARGET, computeHash, targetNeedsRun } from './needs-chrome.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

const SITE_URL = 'https://apwann.org';
export const JOBS_JSON_URL = 'https://apwann.org/jobs/jobs.json';
export const JOBS_PAGE_URL = 'https://apwann.org/jobs/';
export const REGISTER_URL_DEFAULT = 'https://apwann.org/register/';
export const ASPECTS = {
  wide: { width: 1200, height: 628 },
  square: { width: 1080, height: 1080 },
};

const cleanText = (v, max = 300) => String(v == null ? '' : v).replace(/[\x00-\x1f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const safeId = (v, fallback = 'event') => String(v || fallback).replace(/[^A-Za-z0-9_-]/g, '') || fallback;

function normalizeSponsors(sponsors) {
  if (!Array.isArray(sponsors)) return [];
  const out = [];
  for (const s of sponsors) {
    if (s && typeof s === 'object') {
      const name = cleanText(s.name, 80);
      const logoUrl = typeof (s.logoUrl || s.logo) === 'string' && /^https:\/\//.test((s.logoUrl || s.logo).trim())
        ? (s.logoUrl || s.logo).trim()
        : '';
      if (name || logoUrl) out.push({ name, logoUrl });
    } else {
      const name = cleanText(s, 80);
      if (name) out.push({ name, logoUrl: '' });
    }
  }
  return out;
}

function formatSalary(salary) {
  if (!salary) return '';
  if (typeof salary === 'string' || typeof salary === 'number') return cleanText(salary, 80);
  if (typeof salary === 'object') {
    const raw = salary.display || salary.text || salary.range || '';
    if (raw) return cleanText(raw, 80);
    if (salary.min != null && salary.max != null) return `$${salary.min}–$${salary.max}`;
  }
  return '';
}

/**
 * Fetches active job openings from the published jobs board JSON endpoint over HTTPS.
 * Never reads a local sibling path and returns [] gracefully on invalid URLs or network/HTTP errors.
 */
export async function fetchJobsJson(url = JOBS_JSON_URL, fetchImpl = fetch) {
  if (typeof url !== 'string' || !url.trim().startsWith('https://')) {
    return [];
  }
  try {
    const res = await fetchImpl(url.trim(), {
      headers: { 'user-agent': 'APWA-Northern-Nevada-Social-Builder' },
    });
    if (!res || !res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data) ? data : (Array.isArray(data?.jobs) ? data.jobs : []);
    return list.filter(j => j && typeof j === 'object' && cleanText(j.title, 160));
  } catch {
    return [];
  }
}

/**
 * Builds a ready-to-paste LinkedIn/Instagram caption for an upcoming branch luncheon.
 */
export function buildLuncheonCaption(event = {}, details = {}, sponsors = [], registerUrl = '') {
  const name = cleanText(event?.name, 160) || 'APWA Northern Nevada Luncheon';
  const when = cleanText(event?.when || details?.date, 120);
  const where = cleanText(event?.where || details?.where, 160);
  const topic = cleanText(details?.topic || event?.topic, 200);
  const speaker = cleanText(details?.speaker || event?.speaker, 160);
  const regUrl = (typeof registerUrl === 'string' && /^https?:\/\//.test(registerUrl.trim()))
    ? registerUrl.trim()
    : (typeof event?.url === 'string' && /^https?:\/\//.test(event.url.trim()) ? event.url.trim() : REGISTER_URL_DEFAULT);
  const sponsorNames = normalizeSponsors(sponsors).map(s => s.name).filter(Boolean);

  const lines = [/^APWA/i.test(name) ? `Join us for the ${name}!` : `Join APWA Northern Nevada for ${name}!`];
  if (when) lines.push(`When: ${when}`);
  if (where) lines.push(`Where: ${where}`);
  if (topic) lines.push(`Topic: ${topic}`);
  if (speaker) lines.push(`Speaker: ${speaker}`);
  lines.push(`Register: ${regUrl}`);
  if (sponsorNames.length) {
    lines.push(`Thank you to our sponsors: ${sponsorNames.join(', ')}`);
  }
  lines.push('#APWA #APWANorthernNevada #PublicWorks #CivilEngineering #NorthernNevada #Reno');
  return lines.join('\n\n');
}

/**
 * Builds a ready-to-paste LinkedIn/Instagram caption highlighting featured Northern Nevada jobs.
 */
export function buildJobsCaption(jobs = [], jobsPageUrl = JOBS_PAGE_URL) {
  const list = Array.isArray(jobs) ? jobs.filter(j => j && cleanText(j.title, 160)) : [];
  const total = list.length;
  const featured = list.slice(0, 5);
  const pageUrl = (typeof jobsPageUrl === 'string' && /^https?:\/\//.test(jobsPageUrl.trim()))
    ? jobsPageUrl.trim()
    : JOBS_PAGE_URL;

  const lines = [
    `Public Works & Engineering Jobs in Northern Nevada (${total} active opening${total === 1 ? '' : 's'})`,
  ];
  if (featured.length) {
    const bullets = featured.map(j => {
      const title = cleanText(j.title, 140);
      const meta = [cleanText(j.agency, 100), cleanText(j.location, 80), formatSalary(j.salary)].filter(Boolean).join(' · ');
      return meta ? `• ${title} — ${meta}` : `• ${title}`;
    });
    lines.push(bullets.join('\n'));
  }
  lines.push(`View all openings and apply: ${pageUrl}`);
  lines.push('#APWA #APWANorthernNevada #PublicWorks #PublicWorksJobs #CivilEngineering #NorthernNevada');
  return lines.join('\n\n');
}

function promoFileNames(id) {
  return {
    wide: `${id}-wide.png`,
    square: `${id}-square.png`,
  };
}

/**
 * Produces the promo.json manifest structure with captions and file/R2 URLs.
 */
export function buildPromoManifest({
  events = [],
  details = [],
  sponsors = {},
  jobs = [],
  r2PublicBase = '',
  updated = new Date().toISOString(),
} = {}) {
  const detailsById = new Map();
  for (const d of Array.isArray(details) ? details : []) {
    if (d && d.id) detailsById.set(d.id, d);
  }
  const base = String(r2PublicBase || '').trim().replace(/\/+$/, '');
  const toUrl = filename => (base ? `${base}/social/${filename}` : filename);
  const items = [];

  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev || !ev.id) continue;
    const id = `luncheon-${safeId(ev.id)}`;
    const names = promoFileNames(id);
    const det = detailsById.get(ev.id) || {};
    const sp = sponsors && typeof sponsors === 'object' ? (sponsors[ev.id] || []) : [];
    const regUrl = (typeof ev.url === 'string' && /^https?:\/\//.test(ev.url)) ? ev.url : REGISTER_URL_DEFAULT;
    items.push({
      id,
      kind: 'luncheon',
      title: cleanText(ev.name, 160) || 'APWA Northern Nevada Luncheon',
      caption: buildLuncheonCaption(ev, det, sp, regUrl),
      files: {
        wide: toUrl(names.wide),
        square: toUrl(names.square),
      },
      eventId: ev.id,
    });
  }

  const validJobs = Array.isArray(jobs) ? jobs.filter(j => j && cleanText(j.title, 160)) : [];
  if (validJobs.length > 0) {
    const id = 'jobs-latest';
    const names = promoFileNames(id);
    items.push({
      id,
      kind: 'jobs',
      title: 'Public Works & Engineering Jobs in Northern Nevada',
      caption: buildJobsCaption(validJobs, JOBS_PAGE_URL),
      files: {
        wide: toUrl(names.wide),
        square: toUrl(names.square),
      },
      eventId: null,
    });
  }

  return { updated, items };
}

/**
 * Uploads a binary/Buffer object to Cloudflare R2 via the Cloudflare v4 REST API.
 */
export async function uploadToR2({ accountId, apiToken, bucket, key, body, contentType = 'image/png', fetchImpl = fetch }) {
  const encodedKey = String(key).split('/').map(encodeURIComponent).join('/');
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(bucket)}/objects/${encodedKey}`;
  const res = await fetchImpl(endpoint, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${apiToken}`,
      'Content-Type': contentType,
    },
    body,
  });
  if (!res || !res.ok) {
    const status = res ? res.status : 'no-response';
    throw new Error(`R2 upload failed (${status}) for ${key}`);
  }
}

/**
 * Calls the Apps Script draft-email endpoint to create/update a Gmail draft (never sends).
 */
export async function sendDraftEmail({ gasDraftUrl, draftApiKey, to, event, caption, attachments, fetchImpl = fetch }) {
  const payload = {
    op: 'draft-email',
    key: draftApiKey,
    to,
    subject: `Social Promo Cards: ${cleanText(event?.name, 140) || 'APWA Northern Nevada Luncheon'}`,
    eventKey: `social_${safeId(event?.id)}`,
    body: caption,
    attachments,
  };
  const res = await fetchImpl(gasDraftUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
    redirect: 'follow',
  });
  if (!res || !res.ok) {
    throw new Error(`GAS draft-email HTTP ${res ? res.status : 'no-response'}`);
  }
  const json = await res.json();
  if (!json || !json.ok) {
    throw new Error(`GAS draft-email rejected: ${json?.error || 'unknown error'}`);
  }
  return json;
}

function parseArgs(argv) {
  const force = argv.includes('--force');
  let outDir = path.join(ROOT, 'social');
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out-dir') {
      if (i + 1 >= argv.length || !argv[i + 1]) throw new Error('--out-dir requires a directory path');
      outDir = path.resolve(argv[++i]);
    } else if (argv[i].startsWith('--out-dir=')) {
      const val = argv[i].slice('--out-dir='.length);
      if (!val) throw new Error('--out-dir requires a directory path');
      outDir = path.resolve(val);
    }
  }
  return { force, outDir };
}

function readJsonIfExists(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export function buildCardSpecs({ events = [], details = [], sponsors = {}, jobs = [], jobsQrDataUrl = '' } = {}) {
  const detailsById = new Map((Array.isArray(details) ? details : []).filter(d => d && d.id).map(d => [d.id, d]));
  const specs = [];
  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev || !ev.id) continue;
    const id = `luncheon-${safeId(ev.id)}`;
    specs.push({
      id,
      kind: 'luncheon',
      event: ev,
      payload: {
        kind: 'luncheon',
        event: ev,
        details: detailsById.get(ev.id) || {},
        sponsors: normalizeSponsors(sponsors?.[ev.id] || []),
        registerLabel: 'apwann.org/register',
      },
    });
  }
  const validJobs = Array.isArray(jobs) ? jobs : [];
  if (validJobs.length > 0) {
    specs.push({
      id: 'jobs-latest',
      kind: 'jobs',
      event: null,
      payload: {
        kind: 'jobs',
        jobs: validJobs.slice(0, 5).map(j => ({ ...j, salary: formatSalary(j.salary) })),
        totalCount: validJobs.length,
        jobsQrDataUrl,
        jobsBoardLabel: 'apwann.org/jobs',
      },
    });
  }
  return specs;
}

async function renderCards({ root, outDir, events, details, sponsors, jobs }) {
  const templatePath = path.join(root, 'build/social.html');
  const tempHtmlPath = path.join(root, 'build/social.out.html');
  const template = fs.readFileSync(templatePath, 'utf8');
  const jobsQrDataUrl = jobs.length
    ? await QRCode.toDataURL(JOBS_PAGE_URL, { errorCorrectionLevel: 'M', margin: 1, width: 320, color: { dark: '#1B3A6B', light: '#FFFFFF' } })
    : '';
  const specs = buildCardSpecs({ events, details, sponsors, jobs, jobsQrDataUrl });

  fs.mkdirSync(outDir, { recursive: true });
  const rendered = [];
  if (!specs.length) return rendered;

  const jsonSafe = v => JSON.stringify(v).replace(/</g, '\\x3c');
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || undefined,
    args: ['--no-sandbox', '--allow-file-access-from-files'],
  });
  try {
    const page = await browser.newPage();
    for (const spec of specs) {
      const names = promoFileNames(spec.id);
      const files = {};
      for (const [aspect, dims] of Object.entries(ASPECTS)) {
        const html = template.replace('/*PROMO_DATA*/{}', () => jsonSafe({ ...spec.payload, aspect }));
        fs.writeFileSync(tempHtmlPath, html);
        await page.setViewport({ width: dims.width, height: dims.height, deviceScaleFactor: 1 });
        await page.goto('about:blank');
        await page.goto(pathToFileURL(tempHtmlPath).href, { waitUntil: 'networkidle0' });
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all([...document.images].map(img => img.decode().catch(() => {})));
        });
        const filename = names[aspect];
        const outPath = path.join(outDir, filename);
        await page.screenshot({ path: outPath });
        files[aspect] = { filename, outPath };
        console.log('ok  ', path.relative(root, outPath));
      }
      rendered.push({ spec, files });
    }
  } finally {
    await browser.close();
    fs.rmSync(tempHtmlPath, { force: true });
  }
  return rendered;
}

async function runCli() {
  const { force, outDir } = parseArgs(process.argv.slice(2));
  const P = p => path.join(ROOT, p);
  if (!targetNeedsRun(ROOT, { ...SOCIAL_TARGET, force })) {
    console.log('social promo cards are up to date');
    return;
  }

  const events = readJsonIfExists(P('events.json'), []);
  const details = readJsonIfExists(P('event-details.json'), []);
  const sponsors = readJsonIfExists(P('sponsors.json'), {});
  const jobs = await fetchJobsJson(JOBS_JSON_URL);
  const digest = computeHash(ROOT, SOCIAL_INPUTS, { allowMissing: true });

  const rendered = await renderCards({ root: ROOT, outDir, events, details, sponsors, jobs });
  const manifest = buildPromoManifest({
    events,
    details,
    sponsors,
    jobs,
    r2PublicBase: process.env.R2_PUBLIC_BASE || SITE_URL,
  });
  const manifestText = JSON.stringify(manifest, null, 2) + '\n';
  // Cards of luncheons that are over are taken off the site.
  const current = new Set(rendered.flatMap(r => Object.values(r.files).map(f => f.filename)));
  for (const f of fs.readdirSync(outDir)) if (/^(luncheon|jobs)-.*\.png$/.test(f) && !current.has(f)) fs.rmSync(path.join(outDir, f));
  fs.writeFileSync(P('promo.json'), manifestText);

  const cfToken = process.env.CLOUDFLARE_API_TOKEN || '';
  const cfAccount = process.env.CLOUDFLARE_ACCOUNT_ID || '';
  const r2Bucket = process.env.R2_BUCKET || '';
  if (cfToken && cfAccount && r2Bucket) {
    for (const item of rendered) {
      for (const f of Object.values(item.files)) {
        try {
          await uploadToR2({
            accountId: cfAccount,
            apiToken: cfToken,
            bucket: r2Bucket,
            key: `social/${f.filename}`,
            body: fs.readFileSync(f.outPath),
          });
          console.log('r2  ', `social/${f.filename}`);
        } catch (err) {
          console.warn('social: R2 upload skipped/failed:', err.message);
        }
      }
    }
  } else {
    console.log('social: R2 env vars not set; skipping R2 upload');
  }

  const gasUrl = process.env.GAS_DRAFT_URL || '';
  const draftKey = process.env.DRAFT_API_KEY || '';
  const socialEmail = process.env.CHAPTER_SOCIAL_EMAIL || '';
  const firstLuncheon = rendered.find(r => r.spec.kind === 'luncheon');
  if (gasUrl && draftKey && socialEmail && firstLuncheon) {
    const manifestItem = manifest.items.find(i => i.id === firstLuncheon.spec.id);
    const attachments = Object.values(firstLuncheon.files).map(f => ({
      filename: f.filename,
      mimeType: 'image/png',
      data: fs.readFileSync(f.outPath).toString('base64'),
    }));
    try {
      const draftRes = await sendDraftEmail({
        gasDraftUrl: gasUrl,
        draftApiKey: draftKey,
        to: socialEmail,
        event: firstLuncheon.spec.event,
        caption: manifestItem ? manifestItem.caption : '',
        attachments,
      });
      console.log('draft:', draftRes.updated ? 'updated' : 'created', draftRes.draftId || '');
    } catch (err) {
      console.warn('social: GAS draft-email failed:', err.message);
    }
  } else {
    console.log('social: draft-email env vars or luncheon card missing; skipping Gmail draft');
  }

  fs.writeFileSync(P(SOCIAL_STAMP), digest + '\n');
  console.log('social promo cards done');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runCli();
}
