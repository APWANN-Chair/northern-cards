// Past presentations on https://apwann.org/luncheons/. The slides stay in a private Drive folder (SLIDES_FOLDER_ID), shared
// with the Worker's Google account as Viewer. Only files whose name starts with a date (2026-12-17 ...) can be seen or downloaded.
import { DRIVE_READONLY_SCOPE, getGoogleAccessToken } from './sheets.js';
import { jsonResponse } from './utils.js';

const FILES = 'https://www.googleapis.com/drive/v3/files';
const KEY = 'slides:list', KEEP_S = 600;
const TYPES = {
  pdf: 'application/pdf',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

async function drive(url, env, deps) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const token = await getGoogleAccessToken(env, { fetchImpl, nowMs: deps.nowMs, scope: DRIVE_READONLY_SCOPE });
  const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Drive answered ${res.status}`);
  return res;
}

/** A Drive file as the page shows it; null when it is not meant for the page. */
export function slideFile({ id, name, size }) {
  const m = /^(\d{4}-\d{2}-\d{2})(?!\d)[\s_-]*(.*)\.(pdf|pptx?)$/i.exec(String(name || '').trim());
  return m && id ? { id, date: m[1], title: m[2].trim() || 'Presentation', type: m[3].toLowerCase(), size: Number(size) || 0 } : null;
}

async function listSlides(env, deps) {
  const kept = await env.APWA_KV?.get(KEY, 'json').catch(() => null);
  if (kept) return kept;
  const files = [];
  let page = '';
  do {
    const q = new URLSearchParams({ q: `'${env.SLIDES_FOLDER_ID}' in parents and trashed = false`, fields: 'nextPageToken,files(id,name,size)', pageSize: '1000', ...(page ? { pageToken: page } : {}) });
    const data = await (await drive(`${FILES}?${q}`, env, deps)).json();
    files.push(...(data.files || []));
    page = data.nextPageToken || '';
  } while (page);
  const out = files.map(slideFile).filter(Boolean).sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
  await env.APWA_KV?.put(KEY, JSON.stringify(out), { expirationTtl: KEEP_S }).catch(() => {});
  return out;
}

/** GET /api/public/slides: what can be downloaded. GET /api/public/slides/<id>: one of those files. */
export async function handlePublicSlides(request, env, deps = {}) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
  const id = new URL(request.url).pathname.slice('/api/public/slides'.length).replace(/^\//, '');
  try {
    const files = env.SLIDES_FOLDER_ID ? await listSlides(env, deps) : [];
    if (!id) return jsonResponse({ ok: true, files }, 200, { 'Cache-Control': 'public, max-age=300' });
    const f = files.find((x) => x.id === id);   // never another file the Worker's account can read
    if (!f) return jsonResponse({ ok: false, error: 'Not found' }, 404);
    const name = `${f.date} ${f.title}.${f.type}`;
    const headers = {
      'Content-Type': TYPES[f.type],
      'Content-Disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=3600',
      ...(f.size ? { 'Content-Length': String(f.size) } : {}),
    };
    if (request.method === 'HEAD') return new Response(null, { headers });
    const res = await drive(`${FILES}/${encodeURIComponent(id)}?alt=media`, env, deps);
    const size = res.headers.get('Content-Length');   // the list can be ten minutes old
    if (size) headers['Content-Length'] = size; else delete headers['Content-Length'];
    return new Response(res.body, { headers });
  } catch (err) {
    console.error('Past presentations:', err?.message || err);
    return jsonResponse({ ok: false, error: 'The presentations are not available right now. Please try again later.' }, 502);
  }
}
