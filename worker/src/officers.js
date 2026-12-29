// officers.yml, read without a YAML library: who the officers are, and which addresses may use the board.
import { DATA } from './site.js';
export const DEFAULT_OFFICERS_YML_URL = `${DATA}/officers.yml`;
export const ALWAYS_INCLUDE_EMAIL = 'apwann.chair@gmail.com';

const CACHE_KEY = 'officers:access';
const FRESH_MS = 10 * 60 * 1000;
const RECHECK_MS = 60 * 1000;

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

export function parseOfficersYaml(yamlText) {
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

/** The sign-in address of each officer (access_email, or email), plus the chapter's own. The Access policy is made from the same list. */
export function extractAccessEmails(yamlText) {
  const emails = parseOfficersYaml(yamlText).map((o) => o.access_email || o.email);
  return [...new Set([...emails, ALWAYS_INCLUDE_EMAIL].map((e) => String(e || '').trim().toLowerCase()).filter((e) => e.includes('@')))];
}

async function fetchAccessEmails(env, deps) {
  try {
    const res = await (deps.fetchImpl || globalThis.fetch)(env?.OFFICERS_YML_URL || DEFAULT_OFFICERS_YML_URL, { headers: { Accept: 'text/plain' } });
    if (!res?.ok) return null;
    const emails = extractAccessEmails(await res.text());
    return emails.length > 1 ? emails : null;   // only the chapter's address: that was not officers.yml
  } catch {
    return null;
  }
}

/** Every address that may use the board now; the last list read if officers.yml cannot be reached, null if it never was. */
export async function officerEmails(env, deps = {}) {
  const nowMs = typeof deps.nowMs === 'number' ? deps.nowMs : Date.now();
  const saved = await env?.APWA_KV?.get(CACHE_KEY, 'json').catch(() => null);
  const known = Array.isArray(saved?.emails) ? saved.emails : null;
  if (known && nowMs - Number(saved.at) < FRESH_MS) return known;
  const emails = await fetchAccessEmails(env, deps);
  if (emails) await env?.APWA_KV?.put(CACHE_KEY, JSON.stringify({ at: nowMs, emails })).catch(() => {});
  return emails || known;
}

/**
 * Whether a signed-in address is still on the officer list. Cloudflare Access checks the list only when someone signs in, so without
 * this a removed officer would keep the board until that sign-in runs out. The last list read is kept in KV. If no list was
 * ever read, the Access sign-in alone decides, so a site outage cannot lock the board.
 */
export async function isCurrentOfficer(email, env, deps = {}) {
  const who = String(email || '').trim().toLowerCase();
  if (who === ALWAYS_INCLUDE_EMAIL) return true;
  const nowMs = typeof deps.nowMs === 'number' ? deps.nowMs : Date.now();
  const saved = await env?.APWA_KV?.get(CACHE_KEY, 'json').catch(() => null);
  const known = Array.isArray(saved?.emails) ? saved : null;
  const age = known ? nowMs - Number(known.at) : Infinity;
  // An address that is not listed may be a new officer: look again, but not on every request.
  if (known && age < (known.emails.includes(who) ? FRESH_MS : RECHECK_MS)) return known.emails.includes(who);
  const emails = await fetchAccessEmails(env, deps);
  if (emails) {
    await env?.APWA_KV?.put(CACHE_KEY, JSON.stringify({ at: nowMs, emails })).catch(() => {});
    return emails.includes(who);
  }
  return known ? known.emails.includes(who) : true;
}
