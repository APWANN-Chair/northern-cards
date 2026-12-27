import {
  SHEET_MEMBERS,
  SHEET_SPONSORS,
  SP_C,
  sheetIds,
} from './constants.js';
import { getHeadcount } from './headcount.js';
import * as defaultSheets from './sheets.js';
import { normalizeEmail } from './utils.js';

const DEFAULT_EVENTS_JSON_URL = 'https://apwann-chair.github.io/northern-cards/events.json';
const DEFAULT_EVENT_DETAILS_JSON_URL = 'https://apwann-chair.github.io/northern-cards/event-details.json';
const DEFAULT_JOBS_ORIGIN = 'https://apwann-chair.github.io/apwa-nn-jobs-board';
const DEFAULT_OFFICERS_YML_URL = 'https://apwann-chair.github.io/northern-cards/officers.yml';
const PAID_SPONSOR_STATUSES = new Set(['paid', 'thanked']);
const ALLOWED_EMAIL_TAGS = new Set([
  'p', 'br', 'strong', 'b', 'em', 'i', 'u',
  'ul', 'ol', 'li', 'h2', 'h3', 'a', 'blockquote', 'hr',
]);
const VOID_EMAIL_TAGS = new Set(['br', 'hr']);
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

/**
 * Sanitizes board-authored ad-hoc HTML against a strict tag/attribute allowlist:
 * allows only `p, br, strong, b, em, i, u, ul, ol, li, h2, h3, a, blockquote, hr`
 * and `href` matching `https?://` or `mailto:`, stripping scripts, iframes, styles,
 * event handlers, and `javascript:`/`data:` URLs.
 */
export function sanitizeEmailHtml(html) {
  let clean = String(html ?? '')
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
      if (!ALLOWED_EMAIL_TAGS.has(tag)) return '';
      let serialized;
      if (slash) {
        if (VOID_EMAIL_TAGS.has(tag)) return '';
        serialized = `</${tag}>`;
      } else if (VOID_EMAIL_TAGS.has(tag)) {
        serialized = `<${tag}>`;
      } else if (tag === 'a') {
        const href = extractHrefAttr(attrsText);
        serialized = href ? `<a href="${escapeHtml(href)}">` : '<a>';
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

function textToHtmlParagraphs(text) {
  const blocks = String(text || '').trim().split(/\n{2,}/).filter(Boolean);
  if (!blocks.length) return '';
  return blocks
    .map((p) => `<p style="margin:0 0 14px;line-height:1.55;">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

function unquoteYamlScalar(raw) {
  let val = String(raw || '').trim();
  if (!val) return '';
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    return val.slice(1, -1).trim();
  }
  const commentIdx = val.indexOf(' #');
  if (commentIdx >= 0) val = val.slice(0, commentIdx).trim();
  return val;
}

function parseOfficersYaml(yamlText) {
  const lines = String(yamlText || '').split(/\r?\n/);
  let inOfficers = false;
  let current = null;
  const officers = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (!inOfficers) {
      if (/^officers\s*:/.test(trimmed)) inOfficers = true;
      continue;
    }
    if (/^[a-zA-Z_][a-zA-Z0-9_]*\s*:/.test(rawLine)) break;
    if (/^\s*-\s+/.test(rawLine)) {
      if (current) officers.push(current);
      current = {};
      const rest = rawLine.replace(/^\s*-\s+/, '');
      const kv = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.*)$/.exec(rest);
      if (kv) current[kv[1]] = unquoteYamlScalar(kv[2]);
      continue;
    }
    if (current) {
      const kv = /^\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.*)$/.exec(rawLine);
      if (kv) current[kv[1]] = unquoteYamlScalar(kv[2]);
    }
  }
  if (current) officers.push(current);
  return officers;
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

  const sheets = deps.sheets || defaultSheets;
  const opts = { fetchImpl: deps.fetchImpl };
  const ids = sheetIds(env);
  const rows = await sheets.getValues(env, ids.members, `${SHEET_MEMBERS}!A:B`, opts).catch(() => []);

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
 * Resolves recipient list for `'all'`, `'board'`, or `'unregistered'` (Members minus paid Square
 * attendees for `eventId`).
 */
export async function resolveAudience(audience = 'all', eventId = '', env = {}, deps = {}) {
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

  if (mode === 'all') {
    return loadMembers(env, deps);
  }

  if (mode === 'unregistered') {
    const id = String(eventId || '').trim();
    if (!id) {
      throw new Error('Missing eventId for unregistered audience');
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
    if (!kit.signature) notes.push('No signature found in the chapter Gmail.');
    if (kit.skipped?.length) notes.push(`Left out (too large or unreadable): ${kit.skipped.join(', ')}.`);
    return kit;
  } catch {
    notes.push('Could not load the Gmail signature and pictures. Preview again to retry.');
    return {};
  }
}

/**
 * Assembles an APWA Northern Nevada newsletter (clean HTML + plain text with `{{unsubUrl}}`
 * placeholder and zero tracking pixels) from events.json, event-details.json, jobs.json,
 * the last luncheon's paid/thanked Sponsors, and the chapter's Gmail signature and pictures (`deps.newsletterKit`).
 * Pictures are `cid:` images listed in `inline`.
 */
export async function assembleNewsletter(
  env = {},
  { chairNote = '', subject = '', includeJobs = true, now = new Date(), event = null } = {},
  deps = {},
) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();

  const [rawEvents, rawDetails, rawJobs] = await Promise.all([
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

  const sheets = deps.sheets || defaultSheets;
  const opts = { fetchImpl };
  const ids = sheetIds(env);
  const spRows = await sheets.getValues(env, ids.sponsors, `${SHEET_SPONSORS}!A:N`, opts).catch(() => []);

  const paidSponsors = [];
  for (let i = 1; i < spRows.length; i++) {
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
  const allJobs = Array.isArray(rawJobs) ? rawJobs : (Array.isArray(rawJobs?.jobs) ? rawJobs.jobs : null);
  if (includeJobs !== false && !allJobs) notes.push('The jobs list could not be loaded, so jobs are left out.');
  const { seen } = allJobs ? await announcedJobs(env, nowMs) : { seen: new Set() };
  const jobsList = (allJobs || []).filter((j) => !seen.has(jobId(j)));

  const hasNote = Boolean(String(chairNote || '').trim());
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
  const headshotUrl = hasNote ? addPicture('headshot', kit.headshot) : '';
  const signatureUrl = hasNote ? addPicture('penned', kit.penned) : '';
  lastLuncheonSponsors.forEach((s, i) => {
    if (!s.logoUrl) s.logoUrl = addPicture(`logo${i}`, kit.logos?.[s.company]);
  });

  const resolvedSubject = String(subject || '').trim()
    || (upcomingEvent?.name
      ? `APWA Northern Nevada Update: ${upcomingEvent.name}`
      : 'APWA Northern Nevada Branch Update');

  const htmlSections = [];
  const textSections = [];

  if (hasNote) {
    htmlSections.push(`
      <div style="margin-bottom:24px;">
        <h2 style="font-size:17px;color:#1b2a4a;margin:0 0 10px;">Chair's Note</h2>
        ${headshotUrl ? `<img src="${escapeHtml(headshotUrl)}" alt="Branch Chair" width="96" style="width:96px;border-radius:8px;float:right;margin:0 0 10px 14px;">` : ''}
        ${textToHtmlParagraphs(chairNote)}
        ${signatureUrl ? `<p style="margin:10px 0 0;"><img src="${escapeHtml(signatureUrl)}" alt="Chair signature" width="180" style="width:180px;"></p>` : ''}
        ${kit.signature || ''}
      </div>
    `);
    textSections.push(`CHAIR'S NOTE\n${String(chairNote).trim()}${kit.signature ? `\n\n${stripHtmlTags(kit.signature)}` : ''}`);
  }

  if (upcomingEvent) {
    const venue = upcomingEvent.venue || upcomingEvent.where || '';
    const details = [
      upcomingEvent.when || upcomingEvent.date || '',
      upcomingEvent.topic ? `Topic: ${upcomingEvent.topic}` : '',
      upcomingEvent.speaker ? `Speaker: ${upcomingEvent.speaker}` : '',
      upcomingEvent.pdh ? `PDH: ${upcomingEvent.pdh}` : '',
      venue ? `Location: ${venue}` : '',
    ].filter(Boolean);
    const regUrl = upcomingEvent.url || 'https://apwann.org/';

    htmlSections.push(`
      <div style="margin-bottom:24px;padding:16px;background:#f5f7fa;border-left:4px solid #1b2a4a;border-radius:6px;">
        <h2 style="font-size:17px;color:#1b2a4a;margin:0 0 8px;">Upcoming Luncheon: ${escapeHtml(upcomingEvent.name || 'Monthly Luncheon')}</h2>
        ${details.map((d) => `<p style="margin:0 0 4px;font-size:14px;color:#334155;">${escapeHtml(d)}</p>`).join('')}
        <p style="margin:12px 0 0;"><a href="${escapeHtml(regUrl)}" style="display:inline-block;background:#1b2a4a;color:#fff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;font-size:14px;">Register Now</a></p>
      </div>
    `);
    textSections.push(
      `UPCOMING LUNCHEON: ${upcomingEvent.name || 'Monthly Luncheon'}\n${details.join('\n')}\nRegister: ${regUrl}`,
    );
  }

  if (event) {
    htmlSections.push(event.html);
    textSections.push(event.text);
  }

  if (lastLuncheonSponsors.length > 0) {
    const luncheonLabel = lastLuncheonSponsors[0].luncheon || lastEvent?.name || 'our recent luncheon';
    htmlSections.push(`
      <div style="margin-bottom:24px;">
        <h2 style="font-size:17px;color:#1b2a4a;margin:0 0 10px;">Thank You to Our Luncheon Sponsors (${escapeHtml(luncheonLabel)})</h2>
        <div>
          ${lastLuncheonSponsors.map((sp) => (
            `<div style="margin:0 0 10px;">`
            + (sp.logoUrl ? `<img src="${escapeHtml(sp.logoUrl)}" alt="${escapeHtml(sp.company)}" style="max-height:48px;max-width:180px;display:block;margin-bottom:4px;">` : '')
            + `<strong>${escapeHtml(sp.company)}</strong></div>`
          )).join('')}
        </div>
      </div>
    `);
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
    htmlSections.push(`
      <div style="margin-bottom:24px;">
        <h2 style="font-size:17px;color:#1b2a4a;margin:0 0 10px;">Regional Public Works Job Postings</h2>
        <ul style="margin:0;padding-left:20px;">
          ${shownJobs.map((j) => {
            const title = j.title || j.position || 'Open Position';
            const info = jobInfo(j);
            const href = j.url || 'https://apwann.org/jobs/';
            return `<li style="margin:0 0 6px;"><a href="${escapeHtml(href)}" style="color:#1b2a4a;">${escapeHtml(title)}</a>${info ? `<br><span style="font-size:13px;color:#64748b;">${escapeHtml(info)}</span>` : ''}</li>`;
          }).join('')}
        </ul>
        <p style="margin:10px 0 0;font-size:13px;"><a href="https://apwann.org/jobs/" style="color:#1b2a4a;">${more > 0 ? `${more} more new postings on the jobs board` : 'View all job postings'}</a></p>
      </div>
    `);
    textSections.push(
      `JOB POSTINGS\n${shownJobs.map((j) => `- ${j.title || j.position || 'Open Position'}${jobInfo(j) ? ` (${jobInfo(j)})` : ''}: ${j.url || 'https://apwann.org/jobs/'}`).join('\n')}\n${more > 0 ? `${more} more new postings` : 'All postings'}: https://apwann.org/jobs/`,
    );
  } else if (allJobs?.length) {
    htmlSections.push(`
      <p style="margin:0 0 24px;">No new job postings since the last newsletter. <a href="https://apwann.org/jobs/" style="color:#1b2a4a;">See all current openings</a></p>
    `);
    textSections.push('No new job postings since the last newsletter. All current openings: https://apwann.org/jobs/');
  }

  htmlSections.push('<p style="margin:0 0 14px;font-size:14px;">Interested in sponsoring a luncheon? <a href="https://apwann.org/sponsor/" style="color:#1b2a4a;">Tell us here</a>.</p>');
  textSections.push('Interested in sponsoring a luncheon? https://apwann.org/sponsor/');
  if (!hasNote && kit.signature) {
    htmlSections.push(kit.signature);
    textSections.push(stripHtmlTags(kit.signature));
  }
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
  return { ...buildAdHocEmail({ ...message, signature: kit.signature }), notes };
}

export function buildAdHocEmail({ subject = '', bodyHtml = '', bodyText = '', signature = '', event = null } = {}) {
  const cleanSubject = String(subject || '').trim() || 'APWA Northern Nevada Announcement';
  const rawHtml = sanitizeEmailHtml(String(bodyHtml || '').trim());
  const rawText = String(bodyText || '').trim();

  const innerHtml = (rawHtml || textToHtmlParagraphs(rawText)) + (event ? event.html : '') + (signature ? `<br>${signature}` : '');
  const innerText = (rawText || stripHtmlTags(rawHtml)) + (event ? `\n\n${event.text}` : '') + (signature ? `\n\n${stripHtmlTags(signature)}` : '');

  return {
    ok: true,
    subject: cleanSubject,
    html: wrapEmailHtml(cleanSubject, innerHtml),
    text: wrapEmailText(cleanSubject, innerText),
  };
}

function wrapEmailHtml(title, innerHtml) {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#f4f6f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1e293b;">
  <div style="max-width:640px;margin:24px auto;background:#ffffff;border-radius:8px;overflow:hidden;border:1px solid #e2e8f0;">
    <div style="background:#1b2a4a;color:#ffffff;padding:18px 24px;">
      <div style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;opacity:0.85;">APWA Northern Nevada Branch</div>
      <h1 style="margin:4px 0 0;font-size:20px;line-height:1.3;">${escapeHtml(title)}</h1>
    </div>
    <div style="padding:24px;">
      ${innerHtml}
    </div>
    <div style="padding:16px 24px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;line-height:1.5;">
      You are receiving this email as a member of the APWA Northern Nevada Branch.<br>
      <a href="{{unsubUrl}}" style="color:#475569;">Unsubscribe from future emails</a>
    </div>
  </div>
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
