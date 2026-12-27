// The signature and pictures that close the newsletter, kept with the board's data and changed on its Email tab.
// Until they are saved there once, they come from the chapter Gmail and the Newsletter Images folder in Drive.
import { sanitizeEmailHtml, signatureRows } from './email-composer.js';
import { decodeBase64Image, isJpegBytes, isPngBytes } from './utils.js';

const KEY = 'email:look';
const MAX_PICTURE = 200 * 1024;   // each goes out with every newsletter
const MAX_SIGNATURE = 5000;
const PICTURES = [['headshot', 'headshot'], ['penned', 'signature picture']];

const load = (env) => env?.APWA_KV?.get?.(KEY, 'json') ?? null;

/** What the panel shows: the saved copy, or the one from Gmail and Drive to start from. */
export async function readLook(env, driveKit) {
  const saved = await load(env);
  if (saved) return { ok: true, saved: true, ...saved };
  if (!driveKit) return { ok: true, saved: false, signature: '', headshot: null, penned: null };
  const kit = await driveKit({ pictures: true });
  return {
    ok: true,
    saved: false,
    signature: signatureRows(kit.signature).map((l) => `<p>${l}</p>`).join(''),
    headshot: kit.headshot || null,
    penned: kit.penned || null,
  };
}

export async function saveLook(env, body, by, nowMs) {
  const signature = sanitizeEmailHtml(body?.signature);
  if (signature.length > MAX_SIGNATURE) return { ok: false, error: 'The signature is too long.' };
  const look = { signature, by, at: new Date(nowMs).toISOString() };
  for (const [key, label] of PICTURES) {
    // Left out of the request is a mistake, not a removal: that is null.
    if (body?.[key] === undefined) return { ok: false, error: `The ${label} is missing from the request.` };
    look[key] = null;
    if (body[key] === null) continue;
    const img = decodeBase64Image(body[key]?.data, MAX_PICTURE);
    if (!img.ok || !(isPngBytes(img.bytes) || isJpegBytes(img.bytes))) return { ok: false, error: `The ${label} must be a PNG or JPG under 200 KB.` };
    look[key] = { type: isPngBytes(img.bytes) ? 'image/png' : 'image/jpeg', data: body[key].data };
  }
  await env.APWA_KV.put(KEY, JSON.stringify(look));
  return { ok: true, saved: true, ...look };
}

/** The same answer as the Drive kit, from the saved copy once there is one. Drive is then asked only for sponsor logos nobody uploaded. */
export function createLookKit(env, driveKit) {
  return async (ask = {}) => {
    const look = await load(env);
    if (!look) return driveKit ? driveKit(ask) : {};
    const kit = { ok: true, saved: true, signature: look.signature, headshot: null, penned: null, logos: {}, skipped: [] };
    if (!ask.pictures) return kit;
    kit.headshot = look.headshot;
    kit.penned = look.penned;
    if (ask.logos?.length && driveKit) {
      try { kit.logos = (await driveKit(ask)).logos || {}; } catch { /* the newsletter names the sponsor instead */ }
    }
    return kit;
  };
}
