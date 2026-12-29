// Weekly copy, in the chapter's Drive, of what the website keeps only in Cloudflare KV. The file is in the format of
// "wrangler kv bulk put", which puts it back (steps in HANDOFF.md). Speaker headshots are copied once each, as pictures.
// Logos, invoices and saved messages have their own copies. LinkedIn sign-ins are left out on purpose.
import { listAll } from './logo-library.js';
import { createBackupFiler } from './gmail.js';
import { tellChair } from './runbook.js';
import { base64Encode } from './utils.js';

const KEPT = ['invoice-next:', 'invoice-for:', 'email:look', 'newsletter:jobs', 'square-event:', 'square-headshot:', 'square-backup:', 'board-meeting'];
const MESSAGES = 'email:saved';   // also in the file while it fits
const LAST = 'backup:last';   // { at: the last good copy, from: the first try }
const HEADSHOTS = 'backup:headshots';   // the keys already in Drive
const MAX_FILE = 10_000_000;
const DAY = 86400e3;

/** Everything worth keeping, as [{ key, value }]. Expiry dates are left out: a restore would refuse one that has passed. */
export async function collectBackup(env) {
  const items = [];
  for (const prefix of KEPT) {
    for (const { name } of await listAll(env, prefix)) {
      const value = await env.APWA_KV.get(name);
      if (value != null) items.push({ key: name, value });
    }
  }
  const messages = await env.APWA_KV.get(MESSAGES);
  if (messages && JSON.stringify(items).length + JSON.stringify(messages).length < MAX_FILE) items.push({ key: MESSAGES, value: messages });
  return items;
}

async function copyHeadshots(env, file, max = 10) {
  const done = new Set((await env.APWA_KV.get(HEADSHOTS, 'json')) || []);
  const next = (await listAll(env, 'speakers/')).filter((k) => !done.has(k.name)).slice(0, max);
  for (const { name, metadata } of next) {
    const bytes = await env.APWA_KV.get(name, 'arrayBuffer');
    if (!bytes) continue;
    const id = name.slice(9).replace(/\.png$/, '');
    await file({ kind: 'headshot', name: `${id}.${metadata?.type === 'image/jpeg' ? 'jpg' : 'png'}`, data: base64Encode(new Uint8Array(bytes)) });
    done.add(name);
    await env.APWA_KV.put(HEADSHOTS, JSON.stringify([...done]));
  }
}

/** Runs hourly: copies new headshots, and the rest once a week. A failure is tried again next hour; after two weeks the chair is told, once a week. */
export async function backUp(env, deps = {}, now = new Date()) {
  const file = env?.APWA_KV ? createBackupFiler(env, deps) : null;
  if (!file) return false;
  const nowMs = now.getTime(), last = (await env.APWA_KV.get(LAST, 'json')) || {};
  try {
    let made = false;
    if (!last.at || nowMs - last.at >= 7 * DAY - 60_000) {
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(now);
      await file({ kind: 'week', name: `Website backup ${day}.json`, data: JSON.stringify(await collectBackup(env)) });
      await env.APWA_KV.put(LAST, JSON.stringify({ at: nowMs }));
      made = true;
    }
    await copyHeadshots(env, file);
    return made;
  } catch (err) {
    const since = last.at || last.from;
    if (!since) await env.APWA_KV.put(LAST, JSON.stringify({ from: nowMs }));
    const days = since ? Math.floor((nowMs - since) / DAY) : 0;
    if (days >= 14 && days % 7 === 0) {
      await tellChair(env, deps, 'The weekly website backup', now, `The last one was ${days} days ago. The website itself is not affected, and it keeps trying every hour. If this email comes again next week, ask whoever looks after the website to check. The board:`);
    }
    throw err;
  }
}
