// Sponsor logos are kept once per upload (KV `logo:<slug>`, and `logo-original:<slug>` as supplied). This finds a company's
// newest one when it sponsors again, and copies each upload to the chapter's Drive.
import { createLogoFiler } from './gmail.js';
import { base64Encode } from './utils.js';
import { SITE } from './site.js';

const SUFFIXES = new Set(['inc', 'incorporated', 'llc', 'ltd', 'corp', 'corporation', 'co', 'company', 'pllc', 'pc', 'lp', 'llp']);

/** "Acme Civil, Inc." and "ACME Civil" are the same company. */
export function companyKey(name) {
  const words = String(name || '').replace(/^'/, '').toLowerCase().replace(/&/g, ' and ').replace(/['.’]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
  while (words.length > 1 && SUFFIXES.has(words.at(-1))) words.pop();
  return words.join('');
}

export async function listAll(env, prefix) {
  const keys = [];
  let cursor;
  do {
    const page = await env.APWA_KV.list({ prefix, ...(cursor ? { cursor } : {}) });
    keys.push(...page.keys);
    cursor = page.list_complete === false ? page.cursor : '';
  } while (cursor);
  return keys;
}

/** The public address of the newest logo this company uploaded, or ''. */
export async function companyLogoUrl(env, company) {
  const key = companyKey(company);
  if (!key || !env?.APWA_KV?.list) return '';
  const mine = (await listAll(env, 'logo:')).filter((k) => companyKey(k.metadata?.company) === key);
  if (!mine.length) return '';
  const { name, metadata } = mine.reduce((a, b) => ((b.metadata.at || 0) > (a.metadata.at || 0) ? b : a));
  const origin = String(env.SITE_ORIGIN || SITE).replace(/\/+$/, '');
  return `${origin}/api/public/logos/${name.slice(5)}.png?v=${Number(metadata.at || 0).toString(36)}`;
}

/**
 * Hourly: copies one upload that is not in Drive yet to Sponsors > Sponsor Logos, as supplied when that file was kept.
 * One at a time, because an original can be 10 MB. A failure is tried again next hour.
 */
export async function fileLogos(env, deps = {}) {
  const file = createLogoFiler(env, deps);
  if (!file) return 0;
  const [originals, logos, filed] = await Promise.all(['logo-original:', 'logo:', 'logo-filed:'].map((p) => listAll(env, p)));
  const done = new Map(filed.map((k) => [k.name.slice(11), k.metadata?.at]));
  const haveOriginal = new Set(originals.map((k) => k.name.slice(14)));
  const next = [...originals, ...logos.filter((k) => !haveOriginal.has(k.name.slice(5)))]
    .find((k) => k.metadata?.company && done.get(k.name) !== k.metadata.at);
  if (!next) return 0;
  const { company, at, ext = 'png' } = next.metadata;
  const bytes = await env.APWA_KV.get(next.name, 'arrayBuffer');
  if (!bytes) return 0;
  const name = company.replace(/[^A-Za-z0-9 .&()-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Sponsor';
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date(at));
  await file({ filename: `${name} ${day}.${ext}`, data: base64Encode(new Uint8Array(bytes)) });
  // A separate note, so a logo replaced meanwhile is not overwritten with the old one.
  await env.APWA_KV.put(`logo-filed:${next.name}`, '1', { metadata: { at } });
  return 1;
}
