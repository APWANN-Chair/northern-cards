import {
  SHEET_MEMBERS,
  SHEET_SPONSORS,
  SP_C,
  sheetIds,
} from './constants.js';
import { getHeadcount } from './headcount.js';
import { DEFAULT_OFFICERS_YML_URL, parseOfficersYaml } from './officers.js';
import { readTab } from './sheets.js';
import { decodeBase64Image, isJpegBytes, isPngBytes, normalizeEmail } from './utils.js';

const DEFAULT_EVENTS_JSON_URL = 'https://apwann-chair.github.io/northern-cards/events.json';
const DEFAULT_EVENT_DETAILS_JSON_URL = 'https://apwann-chair.github.io/northern-cards/event-details.json';
const DEFAULT_PROMO_JSON_URL = 'https://apwann-chair.github.io/northern-cards/promo.json';
const DEFAULT_JOBS_ORIGIN = 'https://apwann-chair.github.io/apwa-nn-jobs-board';
const PAID_SPONSOR_STATUSES = new Set(['paid', 'thanked']);
const ALLOWED_EMAIL_TAGS = new Set([
  'p', 'br', 'strong', 'b', 'em', 'i', 'u',
  'ul', 'ol', 'li', 'h2', 'h3', 'a', 'blockquote', 'hr', 'span',
]);
const VOID_EMAIL_TAGS = new Set(['br', 'hr']);
/** The chapter's own animated pictures (build/make-gifs.mjs), the only pictures allowed inside the text: name: [width, words for it]. */
const EMAIL_GIFS = {
  barricade: [120, 'Barricade'], cone: [120, 'Traffic cone'], water: [120, 'Water drop'], register: [240, 'Register'],
  'truck-line': [592, ''], 'road-line': [592, ''], 'confetti-line': [592, ''], 'snow-line': [592, ''],
};
/** The moving emoji (build/make-emoji.mjs), named by their character codes: that name as the emoji itself, or ''. */
function movingEmoji(name) {
  const codes = name.split('_').map((c) => Number.parseInt(c, 16));
  if (codes.some((c) => c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff))) return '';
  const emoji = String.fromCodePoint(...codes);
  return /^[\p{Extended_Pictographic}\p{Emoji_Component}]+$/u.test(emoji) ? emoji : '';
}
const DANGEROUS_CONTAINER_RE = /<(script|style|iframe|object|embed|svg|math|noscript|template|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const DANGEROUS_UNCLOSED_RE = /<(script|style|iframe|object|embed|svg|math|noscript|template|textarea|title)(?=[\s/>]|$)[\s\S]*$/gi;

function stripQuote(v) {
  return String(v ?? '').replace(/^'/, '');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function decodeHtmlEntities(str) {
  return String(str ?? '')
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);?/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&colon;/gi, ':');
}

function sanitizeSafeHref(rawAttrValue) {
  const decoded = decodeHtmlEntities(rawAttrValue).replace(/[\u0000-\u001f\u007f]+/g, '').trim();
  const schemeProbe = decoded.replace(/\s+/g, '');
  if (!/^(?:https?:\/\/|mailto:)/i.test(schemeProbe)) {
    return '';
  }
  return decoded;
}

function extractHrefAttr(attrsText) {
  const re = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  let match;
  let lastVal = '';
  while ((match = re.exec(String(attrsText || ''))) !== null) {
    lastVal = match[1] ?? match[2] ?? match[3] ?? '';
  }
  return lastVal ? sanitizeSafeHref(lastVal) : '';
}

function safeColor(value) {
  if (/^#[0-9a-f]{6}$/i.test(value || '')) return value.toLowerCase();
  const rgb = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i.exec(value || '');
  return rgb && rgb.slice(1).every((n) => Number(n) <= 255) ? `#${rgb.slice(1).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}` : '';
}

/** The text and highlight colors in a tag's attributes, as a style of only those, always written back as #rrggbb; or ''. */
function extractColors(attrsText) {
  const attrs = String(attrsText || '');
  const style = /(?:^|\s)style\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs), css = style ? style[1] ?? style[2] : '';
  const color = safeColor(/(?:^|;)\s*color\s*:\s*([^;]+?)\s*(?:;|$)/i.exec(css)?.[1])
    || safeColor(/(?:^|\s)color\s*=\s*["']?(#[0-9a-f]{6})(?=["'\s]|$)/i.exec(attrs)?.[1]);
  const back = safeColor(/(?:^|;)\s*background-color\s*:\s*([^;]+?)\s*(?:;|$)/i.exec(css)?.[1]);
  return [color && `color:${color}`, back && `background-color:${back}`].filter(Boolean).join(';');
}

/**
 * Sanitizes board-authored ad-hoc HTML against a strict tag/attribute allowlist:
 * allows only `p, br, strong, b, em, i, u, ul, ol, li, h2, h3, a, blockquote, hr`
 * and `href` matching `https?://` or `mailto:`, plus `span` with nothing but a text or highlight color (`font` becomes one), `data-button` on a link, and `img` for the chapter's own GIFs and moving emoji, stripping scripts, iframes, styles,
 * event handlers, and `javascript:`/`data:` URLs.
 */
export function sanitizeEmailHtml(html) {
  let clean = String(html ?? '')
    .replace(/<(\/?)div(?=[\s>])/gi, '<$1p')   // how browsers' editors write a new line
    .replace(/<(\/?)font(?=[\s>])/gi, '<$1span')   // and a text color
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!--[\s\S]*$/g, '');

  let prev;
  do {
    prev = clean;
    clean = clean.replace(DANGEROUS_CONTAINER_RE, '');
  } while (clean !== prev);
  clean = clean.replace(DANGEROUS_UNCLOSED_RE, '');

  const keptTags = [];
  clean = clean.replace(
    /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?)\s*(\/?)>/g,
    (_, slash, rawTag, attrsText) => {
      const tag = String(rawTag || '').toLowerCase();
      if (tag === 'img' && !slash) {
        const code = /(?:^|\s)src\s*=\s*"https:\/\/apwann\.org\/assets\/emoji\/([0-9a-f]{2,6}(?:_[0-9a-f]{2,6}){0,9})\.gif"/.exec(attrsText || '')?.[1], emoji = code && movingEmoji(code);
        if (emoji) {
          keptTags.push(`<img src="https://apwann.org/assets/emoji/${code}.gif" alt="${emoji}" width="40">`);
          return `\x01${keptTags.length - 1}\x02`;
        }
        const name = /(?:^|\s)src\s*=\s*"https:\/\/apwann\.org\/assets\/gifs\/([a-z-]+)\.gif"/.exec(attrsText || '')?.[1];
        if (!name || !Object.hasOwn(EMAIL_GIFS, name)) return '';
        keptTags.push(`<img src="https://apwann.org/assets/gifs/${name}.gif" alt="${EMAIL_GIFS[name][1]}" width="${EMAIL_GIFS[name][0]}">`);
        return `\x01${keptTags.length - 1}\x02`;
      }
      if (!ALLOWED_EMAIL_TAGS.has(tag)) return '';
      let serialized;
      if (slash) {
        if (VOID_EMAIL_TAGS.has(tag)) return '';
        serialized = `</${tag}>`;
      } else if (VOID_EMAIL_TAGS.has(tag)) {
        serialized = `<${tag}>`;
      } else if (tag === 'a') {
        const href = extractHrefAttr(attrsText);
        const asButton = /(?:^|\s)data-button(?=[\s=]|$)/i.test(String(attrsText || '').replace(/"[^"]*"|'[^']*'/g, '""')) ? ' data-button' : '';
        serialized = href ? `<a href="${escapeHtml(href)}"${asButton}>` : '<a>';
      } else if (tag === 'span') {
        const colors = extractColors(attrsText);
        serialized = colors ? `<span style="${colors}">` : '<span>';
      } else {
        serialized = `<${tag}>`;
      }
      const token = `\u0001${keptTags.length}\u0002`;
      keptTags.push(serialized);
      return token;
    },
  );

  // Neutralize any unclosed/malformed `<tag` fragments before restoring safe serialized tags.
  clean = clean.replace(/</g, '&lt;');
  clean = clean.replace(/\u0001(\d+)\u0002/g, (_, idx) => keptTags[Number(idx)] || '');
  return clean.trim();
}

function stripHtmlTags(html) {
  return String(html || '')
    .replace(/<img src="https:\/\/apwann\.org\/assets\/emoji\/[^>]*? alt="([^"]*)"[^>]*>/gi, '$1')
    .replace(/<li>/gi, '- ')
    .replace(/<\/(?:ul|ol)>/gi, '\n')
    .replace(/<a [^>]*?href="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, url, label) => (label.includes(url) ? label : `${label} (${url})`))
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/(?:div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .trim();
}

// ---- Look: the colors of the Northern Branch logo. Tables and inline styles, because Outlook ignores the rest. ----
const NAVY = '#1B3A6B', TEAL = '#0E8FB0', ORANGE = '#D9481F', MUTED = '#5A6882';
const DISPLAY = "'Barlow Condensed','Arial Narrow',Arial,sans-serif";
const LOGO_URL = 'https://apwann.org/assets/logo.png';
const heading = (text) => `<h2 style="font-family:${DISPLAY};font-style:italic;font-weight:800;font-size:26px;line-height:1.1;color:${NAVY};margin:0 0 14px;padding:0 0 8px;border-bottom:3px solid ${TEAL};">${escapeHtml(text)}</h2>`;
const button = (url, label) => `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${ORANGE}" style="background:${ORANGE};border-radius:8px;"><a href="${escapeHtml(url)}" style="display:inline-block;padding:13px 26px;color:#ffffff;font-weight:700;font-size:16px;text-decoration:none;">${escapeHtml(label)}</a></td></tr></table>`;
const section = (html) => `<div style="margin:0 0 34px;">${html}</div>`;

/** The lines of text in a signature: no pictures or layout, only links. */
export function signatureRows(html) {
  return String(html || '').replace(/\s+/g, ' ').replace(/<br\b[^>]*>|<\/(?:p|div|td|tr|li|h\d)\s*>/gi, '\n').split('\n')
    .map((l) => sanitizeEmailHtml(l).replace(/<(?!\/?a[\s>])[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/^[\s|]+|[\s|]+$/g, ''))
    .filter((l) => l.replace(/<[^>]*>/g, '').trim());
}

/**
 * The words of the signature for the chair's sign-off: name; title and branch; phone and email. Its pictures and layout are left out: the
 * newsletter already opens with the logo.
 */
function signatureLines(html) {
  const rows = signatureRows(html);
  if (!rows.length) return '';
  const linked = (l) => l.replace(/<a href=/g, `<a style="color:${TEAL};text-decoration:none;" href=`);
  const isContact = (l) => /@|https?:|www\.|\d{3}\D{0,3}\d{4}/.test(l.replace(/<[^>]*>/g, ''));
  const [name, ...title] = rows[0].split('|').map((x) => x.trim());
  const about = rows.slice(1).filter((l) => !isContact(l)), reach = rows.slice(1).filter(isContact);
  const line = (l) => (l ? `<div style="font-size:14px;line-height:1.5;color:${MUTED};">${l}</div>` : '');
  return `<div style="font-size:17px;line-height:1.35;font-weight:700;color:${NAVY};">${linked(name)}</div>`
    + line([...title, ...about.slice(0, 1)].map((l) => l.replace(/<[^>]*>/g, '')).join(', '))
    + about.slice(1).map((l) => line(linked(l))).join('')
    + line(reach.map((l) => `<span style="white-space:nowrap;">${linked(l)}</span>`).join(' &nbsp;&middot;&nbsp; '));
}

/** Styles text from the board's editor. Only call it with sanitized HTML: its tags carry no attributes but a link's href and data-button, and a span's colors. */
function styleRichText(html) {
  const styles = {
    p: 'margin:0 0 14px;line-height:1.6;',
    h2: `font-family:${DISPLAY};font-style:italic;font-weight:800;font-size:24px;line-height:1.15;color:${NAVY};margin:20px 0 8px;`,
    h3: `font-size:17px;color:${TEAL};margin:16px 0 6px;`,
    ul: 'margin:0 0 14px;padding-left:22px;line-height:1.6;',
    ol: 'margin:0 0 14px;padding-left:22px;line-height:1.6;',
    blockquote: `margin:0 0 14px;padding:4px 0 4px 16px;border-left:4px solid ${ORANGE};color:${NAVY};font-size:18px;font-style:italic;`,
    hr: `border:0;border-top:2px solid ${TEAL};margin:20px 0;`,
  };
  return html
    .replace(/<(p|h2|h3|ul|ol|blockquote|hr)>/g, (_, tag) => `<${tag} style="${styles[tag]}">`)
    .replace(/<img src=/g, '<img style="max-width:100%;height:auto;border:0;vertical-align:middle;" src=')
    // the border makes the padding: Outlook ignores padding on a link
    .replace(/<a href=("[^"]*") data-button>/g, `<a style="display:inline-block;background:${ORANGE};border:solid ${ORANGE};border-width:12px 24px;border-radius:8px;color:#ffffff;font-weight:700;line-height:1.2;text-decoration:none;" href=$1>`)
    .replace(/<a href=/g, `<a style="color:${TEAL};font-weight:600;" href=`);
}

function textToHtmlParagraphs(text) {
  const blocks = String(text || '').trim().split(/\n{2,}/).filter(Boolean);
  if (!blocks.length) return '';
  return blocks
    .map((p) => `<p style="margin:0 0 14px;line-height:1.55;">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

async function fetchJsonSafe(url, fetchImpl) {
  if (!url || typeof fetchImpl !== 'function') return null;
  try {
    const res = await fetchImpl(url, { headers: { Accept: 'application/json' } });
    if (!res || !res.ok) return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  }
}

async function loadMembers(env, deps = {}) {
  if (Array.isArray(deps.members)) {
    const seen = new Set();
    const out = [];
    for (const m of deps.members) {
      const email = normalizeEmail(typeof m === 'string' ? m : m?.email);
      if (!email || seen.has(email)) continue;
      seen.add(email);
      out.push({ email, name: typeof m === 'object' ? String(m?.name || '').trim() : '' });
    }
    return out;
  }

  const ids = sheetIds(env);
  const rows = await readTab(env, ids.members, `${SHEET_MEMBERS}!A:B`, deps);

  const seen = new Set();
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const name = stripQuote(rows[i][0]).trim();
    const email = normalizeEmail(stripQuote(rows[i][1]));
    if (!email || seen.has(email)) continue;
    seen.add(email);
    out.push({ email, name });
  }
  return out;
}

async function loadOfficers(env, deps = {}) {
  if (Array.isArray(deps.officers)) {
    return deps.officers;
  }
  if (typeof deps.officersYaml === 'string') {
    return parseOfficersYaml(deps.officersYaml);
  }
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl === 'function') {
    const url = env?.OFFICERS_YML_URL || DEFAULT_OFFICERS_YML_URL;
    try {
      const res = await fetchImpl(url, { headers: { Accept: 'text/plain' } });
      if (res && res.ok) {
        return parseOfficersYaml(await res.text());
      }
    } catch {
      // Fall back to configured env emails below
    }
  }
  const fallback = [];
  if (env?.CHAIR_EMAIL) fallback.push({ name: 'Branch Chair', role: 'Branch Chair', email: env.CHAIR_EMAIL });
  if (env?.TREASURER_EMAIL) fallback.push({ name: 'Branch Treasurer', role: 'Branch Treasurer', email: env.TREASURER_EMAIL });
  return fallback;
}

/**
 * Resolves recipient list for `'all'`, `'board'`, `'unregistered'` (Members minus paid Square
 * attendees for `eventId`), `'registered'` (those attendees), `'custom'` (the `chosen` addresses from the page), or
 * `'test'` (only the chapter's own address).
 */
export async function resolveAudience(audience = 'all', eventId = '', env = {}, deps = {}, chosen = []) {
  const mode = String(audience || 'all').trim().toLowerCase();

  if (mode === 'board') {
    const officers = await loadOfficers(env, deps);
    const seen = new Set();
    const out = [];
    for (const o of officers) {
      const email = normalizeEmail(o?.email);
      if (!email || seen.has(email)) continue;
      seen.add(email);
      out.push({
        email,
        name: String(o?.name || '').trim(),
        role: String(o?.role || '').trim(),
      });
    }
    return out;
  }

  if (mode === 'test') {
    const email = normalizeEmail(env?.CHAIR_EMAIL);
    return email ? [{ email, name: 'Test', role: '' }] : [];
  }

  if (mode === 'all') {
    return loadMembers(env, deps);
  }

  if (mode === 'custom') {
    const list = Array.isArray(chosen) ? chosen : [];
    if (list.length > MAX_CHOSEN) throw new Error(`At most ${MAX_CHOSEN} people can be chosen.`);
    const emails = list.map((e) => normalizeEmail(e));
    const bad = emails.indexOf('');
    if (bad >= 0) throw new Error(`"${String(list[bad]).slice(0, 80)}" is not an email address.`);
    return [...new Set(emails)].map((email) => ({ email, name: '' }));
  }

  if (mode === 'unregistered' || mode === 'registered') {
    const id = String(eventId || '').trim();
    if (!id) {
      throw new Error(`Missing eventId for ${mode} audience`);
    }
    if (mode === 'registered') {
      const { paidEmails = [] } = (await getHeadcount(id, env, deps)) || {};
      return [...new Set(paidEmails.map((e) => normalizeEmail(e)).filter(Boolean))].map((email) => ({ email, name: '' }));
    }
    const [members, hc] = await Promise.all([
      loadMembers(env, deps),
      getHeadcount(id, env, deps),
    ]);
    const paidSet = new Set((hc?.paidEmails || []).map((e) => normalizeEmail(e)).filter(Boolean));
    return members.filter((m) => !paidSet.has(m.email));
  }

  throw new Error(`Unknown audience: ${audience}`);
}

function buildR2AssetUrl(rawOrKey, r2Base) {
  const s = stripQuote(rawOrKey).trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  const base = String(r2Base || '').trim().replace(/\/+$/, '');
  if (!base) return '';
  return `${base}/${s.replace(/^\/+/, '')}`;
}

function parseEventDateMs(ev) {
  const raw = String(ev?.start || ev?.date || '').trim();
  if (!raw) return NaN;
  return Date.parse(raw);
}

/** A luncheon is over once it starts; one with only a date, at the end of that day in Reno. */
function eventIsPast(ev, nowMs) {
  const ms = parseEventDateMs(ev);
  if (!Number.isFinite(ms)) return false;
  return (ev?.start ? ms : ms + 32 * 3600_000) <= nowMs;
}

const JOBS_KEY = 'newsletter:jobs';
const JOBS_REBUILD_MS = 14 * 86400_000;
const MAX_JOBS = 12;
const jobId = (j) => String(j?.id || j?.url || '');

/**
 * Which jobs earlier newsletters already listed. Within 14 days of the last one this is a rebuild, which compares with
 * the newsletter before it, so saving the draft again keeps the same jobs.
 */
async function announcedJobs(env, nowMs) {
  const state = (await env?.APWA_KV?.get?.(JOBS_KEY, 'json').catch(() => null)) || {};
  const rebuild = Boolean(state.built) && nowMs - state.built < JOBS_REBUILD_MS;
  return { state, rebuild, seen: new Set((rebuild ? state.prev : state.seen) || []) };
}

/** Remembers the jobs in a newsletter once its draft to all members is saved. */
export async function markJobsAnnounced(env, ids, nowMs) {
  if (!env?.APWA_KV?.put) return;
  const { state, rebuild } = await announcedJobs(env, nowMs);
  await env.APWA_KV.put(JOBS_KEY, JSON.stringify({
    built: rebuild ? state.built : nowMs,
    prev: (rebuild ? state.prev : state.seen) || [],
    seen: ids,
  }));
}

/** Asks for the signature and pictures; a message without them is still usable, so a failure is only noted. */
async function loadKit(deps, ask, notes) {
  if (typeof deps.newsletterKit !== 'function') return {};
  try {
    const kit = (await deps.newsletterKit(ask)) || {};
    if (!kit.signature) notes.push('No signature yet: add one under Signature and pictures.');
    if (kit.skipped?.length) notes.push(`Left out (too large or unreadable): ${kit.skipped.join(', ')}.`);
    return kit;
  } catch {
    notes.push('Could not load the signature and pictures. Preview again to retry.');
    return {};
  }
}

const MAX_CHOSEN = 2000;   // as many as one draft takes (BULK_DRAFT_MAX in build/checkin.gs)
const MAX_PHOTOS = 4;
const MAX_PHOTO = 150 * 1024;   // each goes out inside every copy
const MAX_GIF = 1536 * 1024;   // sent as it is: making it smaller would stop it moving
const MAX_PICTURES = 3_900_000;   // of base64 in one message (4,000,000 in inlineImages_ in build/checkin.gs)

function checkPictures(inline) {
  if (inline.reduce((n, p) => n + p.data.length, 0) > MAX_PICTURES) throw new Error('The pictures and GIFs are too large together (about 2.8 MB at most). Remove one or use a smaller GIF.');
}

/** The Branch News photos, checked: [{ type, data, caption }]. Throws on anything but a few small PNG, JPG or GIF pictures. */
export function cleanPhotos(list) {
  if (list == null) return [];
  if (!Array.isArray(list) || list.length > MAX_PHOTOS) throw new Error(`A message takes up to ${MAX_PHOTOS} photos.`);
  return list.map((p) => {
    const caption = String(p?.caption ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (/^R0lGOD[dl]h/.test(String(p?.data))) {
      const gif = decodeBase64Image(p.data, MAX_GIF);
      if (!gif.ok || gif.bytes.length < 10) throw new Error('Each GIF must be under 1.5 MB.');
      return { type: 'image/gif', data: String(p.data), caption, width: gif.bytes[6] + gif.bytes[7] * 256 || 288 };
    }
    const img = decodeBase64Image(p?.data, MAX_PHOTO);
    const png = img.ok && isPngBytes(img.bytes);
    if (!png && !(img.ok && isJpegBytes(img.bytes))) throw new Error('Each photo must be a PNG or JPG under 150 KB, or a GIF under 1.5 MB.');
    return { type: png ? 'image/png' : 'image/jpeg', data: String(p.data), caption };
  });
}

const MAX_BANNER = 700 * 1024;

/** The headline made on the board (build/fancy.html): { type, data, text, code, width }, or null. code holds the settings to change it later. Throws on anything but a GIF. */
export function cleanBanner(b) {
  if (b == null) return null;
  const text = String(b.text ?? '').replace(/[\x00-\x1f\x7f\s]+/g, ' ').trim().slice(0, 350), img = decodeBase64Image(b.data, MAX_BANNER);
  if (!text || !img.ok || !/^GIF89a/.test(String.fromCharCode(...img.bytes.slice(0, 6)))) throw new Error('The headline must be a GIF under 700 KB, with its words.');
  return { type: 'image/gif', data: String(b.data), text, code: /^rt1\.[\w-]{1,9000}$/.test(String(b.code)) ? b.code : '', width: Math.min(592, img.bytes[6] + img.bytes[7] * 256) || 592 };
}
/** The words are the alt text, styled to stand in for the picture where pictures are blocked. */
const bannerHtml = (b, addPicture) => (b ? `<img src="${addPicture('banner', b)}" alt="${escapeHtml(b.text)}" width="${b.width}" style="display:block;width:100%;max-width:${b.width}px;height:auto;border:0;border-radius:10px;margin:0 auto 24px;font-family:${DISPLAY};font-size:28px;font-weight:800;line-height:1.2;color:${NAVY};">` : '');

/** Photos two to a row (an odd first one across), with their captions; '' when there are none. */
function photoTable(photos, addPicture) {
  if (!photos.length) return '';
  const cell = (p, i, wide) => `<td valign="top" width="${wide ? '100%' : '50%'}"${wide ? ' colspan="2"' : ''} style="padding:0 4px 12px;"><img src="${addPicture(`photo${i}`, p)}" alt="${escapeHtml(p.caption || 'Branch event photo')}" width="${Math.min(p.width || 584, wide ? 584 : 288)}" style="display:block;width:100%;${p.width ? `max-width:${p.width}px;` : ''}height:auto;border:0;border-radius:8px;">${p.caption ? `<p style="margin:6px 0 0;font-size:13px;line-height:1.4;color:${MUTED};">${escapeHtml(p.caption)}</p>` : ''}</td>`;
  const cells = photos.map((p, i) => cell(p, i, i === 0 && photos.length % 2 === 1));
  const rows = photos.length % 2 ? [cells.shift()] : [];
  while (cells.length) rows.push(cells.splice(0, 2).join(''));
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 6px;">${rows.map((r) => `<tr>${r}</tr>`).join('')}</table>`;
}
const photoCaptions = (photos) => photos.filter((p) => p.caption).map((p) => `Photo: ${p.caption}`);

/** The Branch News section: the photos, then the text. Null when there is neither. */
function branchNews(newsHtml, photos, addPicture) {
  const words = sanitizeEmailHtml(newsHtml);
  const text = stripHtmlTags(words);
  if (!text && !photos.length) return null;
  return {
    html: section(heading('Branch News') + photoTable(photos, addPicture) + (text ? styleRichText(words) : '')),
    text: ['BRANCH NEWS', text, ...photoCaptions(photos)].filter(Boolean).join('\n'),
  };
}

/** The Young Professionals section, what happened and what is coming up, or null when both are empty. */
function youngProfessionals(yp) {
  const parts = [['What Happened', yp?.past], ['Coming Up', yp?.next]]
    .map(([label, html]) => [label, sanitizeEmailHtml(html)])
    .filter(([, html]) => stripHtmlTags(html));
  if (!parts.length) return null;
  return {
    html: section(heading('Young Professionals') + parts.map(([label, html]) => `<p style="margin:18px 0 6px;font-size:16px;font-weight:700;color:${TEAL};">${label}</p>${styleRichText(html)}`).join('')),
    text: `YOUNG PROFESSIONALS\n${parts.map(([label, html]) => `${label}:\n${stripHtmlTags(html)}`).join('\n\n')}`,
  };
}

/**
 * Assembles an APWA Northern Nevada newsletter (clean HTML + plain text with `{{unsubUrl}}`
 * placeholder and zero tracking pixels) from events.json, event-details.json, jobs.json,
 * the last luncheon's paid/thanked Sponsors, and the chapter's Gmail signature and pictures (`deps.newsletterKit`).
 * Pictures are `cid:` images listed in `inline`.
 */
export async function assembleNewsletter(
  env = {},
  { chairNote = '', chairNoteHtml = '', subject = '', includeJobs = true, includeSpeaker = true, newsHtml = '', photos = [], banner = null, yp = null, now = new Date(), event = null } = {},
  deps = {},
) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();

  const [rawEvents, rawDetails, rawJobs, rawPromo] = await Promise.all([
    Array.isArray(deps.events)
      ? deps.events
      : fetchJsonSafe(env?.EVENTS_JSON_URL || DEFAULT_EVENTS_JSON_URL, fetchImpl),
    Array.isArray(deps.eventDetails)
      ? deps.eventDetails
      : fetchJsonSafe(env?.EVENT_DETAILS_JSON_URL || DEFAULT_EVENT_DETAILS_JSON_URL, fetchImpl),
    includeJobs === false
      ? null
      : (Array.isArray(deps.jobs)
        ? deps.jobs
        : fetchJsonSafe(
          env?.JOBS_JSON_URL || `${String(env?.JOBS_ORIGIN || DEFAULT_JOBS_ORIGIN).replace(/\/+$/, '')}/jobs.json`,
          fetchImpl,
        )),
    deps.promo || fetchJsonSafe(env?.PROMO_JSON_URL || DEFAULT_PROMO_JSON_URL, fetchImpl),
  ]);

  const eventsList = Array.isArray(rawEvents) ? rawEvents : (Array.isArray(rawEvents?.events) ? rawEvents.events : []);
  const detailsList = Array.isArray(rawDetails) ? rawDetails : [];
  const detailsById = new Map(detailsList.filter((d) => d?.id).map((d) => [String(d.id), d]));

  const mergedEvents = eventsList
    .filter((ev) => ev?.id)
    .map((ev) => {
      const det = detailsById.get(String(ev.id)) || {};
      return { ...det, ...ev, id: String(ev.id) };
    });
  for (const det of detailsList) {
    if (det?.id && !mergedEvents.some((e) => e.id === String(det.id))) {
      mergedEvents.push({ ...det, id: String(det.id) });
    }
  }
  mergedEvents.sort((a, b) => (parseEventDateMs(a) || 0) - (parseEventDateMs(b) || 0));

  const upcomingEvent = mergedEvents.find((ev) => !eventIsPast(ev, nowMs)) || null;
  const lastEvent = mergedEvents.filter((ev) => eventIsPast(ev, nowMs)).pop() || null;

  const ids = sheetIds(env);
  const spRows = await readTab(env, ids.sponsors, `${SHEET_SPONSORS}!A:N`, { ...deps, fetchImpl }).catch(() => null);

  const paidSponsors = [];
  for (let i = 1; i < (spRows?.length || 0); i++) {
    const r = spRows[i];
    const company = stripQuote(r[SP_C.Company]).trim();
    const status = stripQuote(r[SP_C.Status]).trim().toLowerCase();
    if (!company || !PAID_SPONSOR_STATUSES.has(status)) continue;
    paidSponsors.push({
      company,
      luncheon: stripQuote(r[SP_C.Luncheon]).trim(),
      eventId: stripQuote(r[SP_C['Event ID']]).trim(),
      logoUrl: buildR2AssetUrl(r[SP_C.Logo], env?.R2_PUBLIC_BASE),
      received: String(r[SP_C.Received] || ''),
    });
  }

  // Only the last luncheon's sponsors: nobody is thanked for a luncheon still to come.
  const lastMonth = /^(\d{4})-(\d{2})/.exec(String(lastEvent?.date || lastEvent?.start || ''));
  const lastIds = lastEvent ? [lastEvent.id, lastMonth ? `m${lastMonth[1]}${lastMonth[2]}` : ''].filter(Boolean) : [];
  const lastLuncheonSponsors = paidSponsors.filter((s) => lastIds.includes(s.eventId));

  const notes = [];
  if (!spRows) notes.push('The sponsor list could not be read, so nobody is thanked. Preview again in a minute.');
  const allJobs = Array.isArray(rawJobs) ? rawJobs : (Array.isArray(rawJobs?.jobs) ? rawJobs.jobs : null);
  if (includeJobs !== false && !allJobs) notes.push('The jobs list could not be loaded, so jobs are left out.');
  const { seen } = allJobs ? await announcedJobs(env, nowMs) : { seen: new Set() };
  const jobsList = (allJobs || []).filter((j) => !seen.has(jobId(j)));

  const noteHtml = sanitizeEmailHtml(chairNoteHtml) || textToHtmlParagraphs(chairNote);
  const noteText = stripHtmlTags(noteHtml);
  const hasNote = Boolean(noteText);
  const kit = await loadKit(deps, {
    pictures: true,
    logos: lastLuncheonSponsors.filter((s) => !s.logoUrl).map((s) => s.company),
  }, notes);
  const inline = [];
  const addPicture = (cid, pic) => {
    if (!pic?.data) return '';
    inline.push({ cid, type: pic.type, data: pic.data });
    return `cid:${cid}`;
  };
  const headshotUrl = addPicture('headshot', kit.headshot);
  const signatureUrl = addPicture('penned', kit.penned);
  if (kit.ok && !headshotUrl) notes.push('No headshot yet: add one under Signature and pictures.');
  if (kit.ok && !signatureUrl) notes.push('No signature picture yet: add one under Signature and pictures.');
  lastLuncheonSponsors.forEach((s, i) => {
    if (!s.logoUrl) s.logoUrl = addPicture(`logo${i}`, kit.logos?.[s.company]);
    if (kit.ok && !s.logoUrl) notes.push(`No logo for ${s.company}: upload it on the Sponsors tab.`);
  });

  const resolvedSubject = String(subject || '').trim()
    || (upcomingEvent?.name
      ? `APWA Northern Nevada Update: ${upcomingEvent.name}`
      : 'APWA Northern Nevada Branch Update');

  const htmlSections = [];
  const textSections = [];

  // The chair signs off under the note, or at the end when there is none.
  const contact = signatureLines(kit.signature);
  // Like a letter: signed under the note, then who that is.
  const signOff = headshotUrl || signatureUrl || contact ? `
    ${signatureUrl ? `<img src="${signatureUrl}" alt="Chair's signature" width="180" style="display:block;width:180px;height:auto;border:0;margin:20px 0 16px;">` : ''}
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0;"><tr>
      ${headshotUrl ? `<td valign="middle" width="100" style="padding:0 14px 0 0;"><img src="${headshotUrl}" alt="Branch Chair" width="86" style="display:block;width:86px;height:auto;border:0;"></td>` : ''}
      <td valign="middle">${contact}</td>
    </tr></table>` : '';
  const signOffText = kit.signature ? `\n\n${stripHtmlTags(kit.signature)}` : '';

  const top = cleanBanner(banner);
  if (top) {
    htmlSections.push(bannerHtml(top, addPicture));
    textSections.push(top.text);
  }

  if (hasNote) {
    htmlSections.push(section(heading('From the Chair') + styleRichText(noteHtml) + signOff));
    textSections.push(`FROM THE CHAIR\n${noteText}${signOffText}`);
  }

  if (upcomingEvent) {
    const venue = upcomingEvent.venue || upcomingEvent.where || '';
    const details = [
      ['When', upcomingEvent.when || upcomingEvent.date],
      ['Topic', upcomingEvent.topic],
      ['Speaker', upcomingEvent.speaker],
      ['PDH', upcomingEvent.pdh],
      ['Location', venue],
    ].filter(([, v]) => v);
    const name = upcomingEvent.name || 'Monthly Luncheon';
    const regUrl = upcomingEvent.url || 'https://apwann.org/';
    // The board's promo card for this luncheon, with the speaker's photo.
    const card = (Array.isArray(rawPromo?.items) ? rawPromo.items : []).find((x) => x?.kind === 'luncheon' && String(x.eventId) === upcomingEvent.id)?.files?.wide;
    const cardUrl = /^https:\/\/apwann\.org\/social\/[\w-]+\.png$/.test(String(card)) ? card : '';
    // The talk and the speakers, as written on the Square listing (build/event-details.mjs).
    const list = (v) => (Array.isArray(v) ? v : []);
    const abstract = includeSpeaker === false ? [] : list(upcomingEvent.abstract).map(String);
    const bios = includeSpeaker === false ? [] : list(upcomingEvent.bios).filter((b) => list(b?.text).length);
    if (includeSpeaker !== false && !abstract.length && !bios.length) notes.push('The Square listing has no talk description or speaker bio yet.');
    const para = (t) => `<p style="margin:0 0 12px;font-size:15px;line-height:1.6;">${escapeHtml(t)}</p>`;
    const small = (t) => `<p style="margin:18px 0 6px;font-size:16px;font-weight:700;color:${TEAL};">${t}</p>`;
    const story = (abstract.length ? small('About the Talk') + abstract.map(para).join('') : '')
      + bios.map((b) => small(`About ${escapeHtml(b.name || 'the Speaker')}`)
        + (b.role ? `<p style="margin:0 0 8px;font-size:13px;color:${MUTED};">${escapeHtml(b.role)}</p>` : '') + b.text.map((t) => para(String(t))).join('')).join('');
    const storyText = [
      abstract.length ? `About the talk:\n${abstract.join('\n\n')}` : '',
      ...bios.map((b) => `About ${b.name || 'the speaker'}:\n${b.text.join('\n\n')}`),
    ].filter(Boolean).join('\n\n');
    htmlSections.push(section(`${heading('Next Luncheon')}
      ${cardUrl ? `<a href="${escapeHtml(regUrl)}"><img src="${cardUrl}" alt="${escapeHtml(name)}" width="592" style="display:block;width:100%;max-width:592px;height:auto;border-radius:10px;margin:0 0 16px;"></a>` : ''}
      <p style="margin:0 0 8px;font-size:19px;font-weight:700;color:${NAVY};">${escapeHtml(name)}</p>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 18px;font-size:15px;line-height:1.45;">
        ${details.map(([k, v]) => `<tr><td valign="top" style="padding:3px 14px 3px 0;color:${ORANGE};font-weight:700;">${k}</td><td valign="top" style="padding:3px 0;">${escapeHtml(v)}</td></tr>`).join('')}
      </table>
      ${story ? `<div style="margin:0 0 20px;">${story}</div>` : ''}
      ${button(regUrl, 'Register Now')}`));
    textSections.push(`NEXT LUNCHEON: ${name}\n${details.map(([k, v]) => `${k}: ${v}`).join('\n')}${storyText ? `\n\n${storyText}\n` : ''}\nRegister: ${regUrl}`);
  }

  if (event) {
    htmlSections.push(event.html);
    textSections.push(event.text);
  }

  const news = branchNews(newsHtml, cleanPhotos(photos), addPicture);
  if (news) {
    htmlSections.push(news.html);
    textSections.push(news.text);
  }

  const ypPart = youngProfessionals(yp);
  if (ypPart) {
    htmlSections.push(ypPart.html);
    textSections.push(ypPart.text);
  }

  if (lastLuncheonSponsors.length > 0) {
    const luncheonLabel = lastLuncheonSponsors[0].luncheon || lastEvent?.name || 'our recent luncheon';
    htmlSections.push(section(`${heading('Thank You, Sponsors')}
      <p style="margin:0 0 14px;">${escapeHtml(luncheonLabel)} was made possible by:</p>
      ${lastLuncheonSponsors.map((sp) => `<div style="display:inline-block;vertical-align:middle;margin:0 24px 14px 0;">${
        sp.logoUrl ? `<img src="${escapeHtml(sp.logoUrl)}" alt="${escapeHtml(sp.company)}" height="60" style="display:block;height:60px;width:auto;margin:0 0 4px;">` : ''
      }<strong style="color:${NAVY};">${escapeHtml(sp.company)}</strong></div>`).join('')}`));
    textSections.push(
      `THANK YOU TO OUR SPONSORS (${luncheonLabel})\n${lastLuncheonSponsors.map((s) => `- ${s.company}`).join('\n')}`,
    );
  }

  if (jobsList.length > 0) {
    const shownJobs = jobsList.slice(0, MAX_JOBS);
    const more = jobsList.length - shownJobs.length;
    const jobInfo = (j) => {
      const closes = String(j.closes || '').trim();
      return [j.agency || j.company || j.organization, j.location, closes && !/^(closes|open)/i.test(closes) ? `Closes: ${closes}` : closes]
        .map((x) => String(x || '').trim()).filter(Boolean).join(' · ');
    };
    htmlSections.push(section(`${heading('New Job Openings')}
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
        ${shownJobs.map((j) => {
          const info = jobInfo(j);
          return `<tr><td style="padding:9px 0 9px 14px;border-left:4px solid ${TEAL};border-bottom:1px solid #E3E9F1;"><a href="${escapeHtml(j.url || 'https://apwann.org/jobs/')}" style="color:${NAVY};font-weight:700;text-decoration:none;">${escapeHtml(j.title || j.position || 'Open Position')}</a>${info ? `<br><span style="font-size:13px;color:${MUTED};">${escapeHtml(info)}</span>` : ''}</td></tr>`;
        }).join('')}
      </table>
      <p style="margin:14px 0 0;"><a href="https://apwann.org/jobs/" style="color:${TEAL};font-weight:700;">${more > 0 ? `See ${more} more new openings` : 'See all openings'}</a></p>`));
    textSections.push(
      `JOB POSTINGS\n${shownJobs.map((j) => `- ${j.title || j.position || 'Open Position'}${jobInfo(j) ? ` (${jobInfo(j)})` : ''}: ${j.url || 'https://apwann.org/jobs/'}`).join('\n')}\n${more > 0 ? `${more} more new postings` : 'All postings'}: https://apwann.org/jobs/`,
    );
  } else if (allJobs?.length) {
    htmlSections.push(`
      <p style="margin:0 0 34px;">No new job postings since the last newsletter. <a href="https://apwann.org/jobs/" style="color:#0E8FB0;font-weight:700;">See all current openings</a></p>
    `);
    textSections.push('No new job postings since the last newsletter. All current openings: https://apwann.org/jobs/');
  }

  htmlSections.push(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;"><tr><td bgcolor="#E8F4F8" style="background:#E8F4F8;border-radius:10px;padding:16px 20px;"><strong style="color:${NAVY};">Interested in sponsoring a luncheon?</strong> <a href="https://apwann.org/sponsor/" style="color:${TEAL};font-weight:700;">Tell us here</a></td></tr></table>`);
  textSections.push('Interested in sponsoring a luncheon? https://apwann.org/sponsor/');
  if (!hasNote && signOff) {
    htmlSections.push(signOff);
    if (signOffText) textSections.push(signOffText.trim());
  }
  checkPictures(inline);
  const html = wrapEmailHtml(resolvedSubject, htmlSections.join('\n'));
  const text = wrapEmailText(resolvedSubject, textSections.join('\n\n'));

  return {
    ok: true,
    subject: resolvedSubject,
    html,
    text,
    inline,
    notes,
    jobIds: (allJobs || []).map(jobId).filter(Boolean),
    meta: {
      upcomingEventId: upcomingEvent?.id || null,
      lastSponsorCount: lastLuncheonSponsors.length,
      jobsCount: jobsList.length,
    },
  };
}

/**
 * Wraps an ad-hoc announcement with the APWA Northern Nevada header, the chapter's Gmail signature and the
 * `{{unsubUrl}}` footer.
 */
export async function composeAdHocEmail(message, deps = {}) {
  const notes = [];
  const kit = await loadKit(deps, {}, notes);
  const inline = [];
  const photos = cleanPhotos(message.photos);
  const addPicture = (cid, p) => { inline.push({ cid, type: p.type, data: p.data }); return `cid:${cid}`; };
  const banner = cleanBanner(message.banner);
  const topHtml = bannerHtml(banner, addPicture), photosHtml = photoTable(photos, addPicture);
  checkPictures(inline);
  return {
    ...buildAdHocEmail({ ...message, bannerHtml: topHtml, bannerText: banner?.text, photosHtml, photosText: photoCaptions(photos).join('\n'), signature: kit.saved ? signatureLines(kit.signature) : kit.signature }),
    ...(inline.length ? { inline } : {}),
    notes,
  };
}

export function buildAdHocEmail({ subject = '', bodyHtml = '', bodyText = '', signature = '', event = null, photosHtml = '', photosText = '', bannerHtml: topHtml = '', bannerText = '' } = {}) {
  const cleanSubject = String(subject || '').trim() || 'APWA Northern Nevada Announcement';
  const rawHtml = sanitizeEmailHtml(String(bodyHtml || '').trim());
  const rawText = String(bodyText || '').trim();

  const innerHtml = topHtml + photosHtml + (styleRichText(rawHtml) || textToHtmlParagraphs(rawText)) + (event ? event.html : '') + (signature ? `<br>${signature}` : '');
  const innerText = (bannerText ? `${bannerText}\n\n` : '') + (rawText || stripHtmlTags(rawHtml)) + (photosText ? `\n\n${photosText}` : '') + (event ? `\n\n${event.text}` : '') + (signature ? `\n\n${stripHtmlTags(signature)}` : '');

  return {
    ok: true,
    subject: cleanSubject,
    html: wrapEmailHtml(cleanSubject, innerHtml),
    text: wrapEmailText(cleanSubject, innerText),
  };
}

/** Why someone got the message; board-api.js rewords it when the audience is not the listserv. */
export const MEMBER_LINE = 'You are receiving this email as a member of the APWA Northern Nevada Branch.';

function wrapEmailHtml(title, innerHtml) {
  const stripe = [ORANGE, TEAL, NAVY].map((c) => `<td width="33%" height="6" bgcolor="${c}" style="background:${c};height:6px;line-height:6px;font-size:0;">&nbsp;</td>`).join('');
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#E8EEF6;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#E8EEF6" style="background:#E8EEF6;"><tr><td align="center" style="padding:20px 8px;">
  <table role="presentation" width="640" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:640px;background:#ffffff;font-family:Barlow,'Segoe UI',Arial,sans-serif;font-size:16px;line-height:1.5;color:#14233F;">
    <tr><td align="center" style="padding:20px 24px 16px;"><a href="https://apwann.org/"><img src="${LOGO_URL}" alt="APWA Nevada Chapter, Northern Branch" width="230" style="display:block;width:230px;height:auto;border:0;"></a></td></tr>
    <tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${stripe}</tr></table></td></tr>
    <tr><td bgcolor="${NAVY}" style="background:${NAVY};padding:24px;"><h1 style="font-family:${DISPLAY};font-style:italic;font-weight:800;font-size:34px;line-height:1.1;color:#ffffff;margin:0;">${escapeHtml(title)}</h1></td></tr>
    <tr><td style="padding:28px 24px 14px;">
      ${innerHtml}
    </td></tr>
    <tr><td bgcolor="#F3F6FA" style="background:#F3F6FA;border-top:1px solid #D5DCE8;padding:18px 24px;font-size:12px;line-height:1.5;color:${MUTED};">
      ${MEMBER_LINE}<br>
      <a href="https://apwann.org/" style="color:${MUTED};">apwann.org</a> &nbsp;|&nbsp; <a href="{{unsubUrl}}" style="color:${MUTED};">Unsubscribe from future emails</a>
    </td></tr>
  </table>
</td></tr></table>
</body>
</html>`;
}

function wrapEmailText(title, innerText) {
  return [
    'APWA Northern Nevada Branch',
    title,
    '='.repeat(Math.min(title.length || 24, 60)),
    '',
    innerText,
    '',
    '---',
    'To unsubscribe from future APWA Northern Nevada emails, open:',
    '{{unsubUrl}}',
  ].join('\n');
}
