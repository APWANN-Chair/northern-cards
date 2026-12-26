import { SHEET_SPONSORS, SP_C, SP_HEAD, sheetIds, sponsorRowKey } from './constants.js';
import { createGmailDrafter } from './gmail.js';
import { callRosterLock, RosterLock } from './roster-lock.js';
import * as defaultSheets from './sheets.js';
import { normalizeEmail } from './utils.js';

const SETTINGS_TAB = 'PDH Settings';
const LATEST_DAYS = 60;   // a sponsor who pays late is still thanked, up to this long after the luncheon
const MAX_PER_RUN = 20;
const SENT_TTL_SEC = 365 * 86400;
// The wording is on the PDH Settings tab (shared with the APWA PDH menu); these are the same defaults.
const DEFAULTS = {
  'Sponsor thank-you subject': 'Thank you for sponsoring the APWA Northern Branch luncheon',
  'Sponsor thank-you message': 'Hi {{CONTACT_FIRST}},\n\nOn behalf of the APWA Nevada Chapter, Northern Branch, thank you to {{COMPANY}} for sponsoring {{LUNCHEON}}. Sponsors like you keep our monthly luncheons affordable and help local public works professionals learn and connect.\n\nWe hope to see you at a luncheon soon.\n\n{{SIGNER}}\n{{SIGNER_TITLE}}, {{PROVIDER}}',
  'Signed by': 'Randall Rice, PE',
  'Signer title': 'Branch Chair',
  Provider: 'APWA Nevada Chapter, Northern Branch',
};

const plain = (v) => String(v ?? '').replace(/^'/, '').trim();
const fill = (text, map) => String(text).replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (Object.hasOwn(map, k) ? map[k] : m));
const dayNumber = (ymd) => Date.parse(`${ymd}T00:00:00Z`) / 86400_000;

// A sponsor can be on a Square event, or on a month chosen before the event existed (m202703).
function luncheonDate(eventId, events) {
  const month = /^m(\d{4})(\d{2})$/.exec(eventId);
  const ev = events.find((e) => e.date && (month ? e.date.startsWith(`${month[1]}-${month[2]}`) : e.id === eventId));
  return ev?.date || '';
}

/**
 * Thanks each sponsor marked Paid whose luncheon is over. Runs with the 9 AM Pacific runbook.
 * Normally it saves a draft in the chapter Gmail and leaves the row Paid, for the chair to send and mark Thanked.
 * With SPONSOR_THANKS_MODE = "send" it emails the sponsor and marks the row Thanked itself.
 * One that fails is tried again the next morning.
 */
export async function runSponsorThanks({ today, events, env, deps, sendEmail, replyTo, now = new Date() }) {
  const sending = String(env?.SPONSOR_THANKS_MODE || '').trim().toLowerCase() === 'send';
  const deliver = sending ? sendEmail : (deps.draftEmail || createGmailDrafter(env, deps));
  if (!deliver) return [];
  const sheets = deps.sheets || defaultSheets;
  const opts = { fetchImpl: deps.fetchImpl };
  const ids = sheetIds(env);
  const kv = env?.APWA_KV;
  const rows = await sheets.getValues(env, ids.sponsors, `${SHEET_SPONSORS}!A:N`, opts);

  const due = rows.slice(1)
    .map((r) => SP_HEAD.map((_, i) => r[i] ?? ''))
    .filter((r) => {
      if (plain(r[SP_C.Status]) !== 'Paid' || !normalizeEmail(plain(r[SP_C.Email]))) return false;
      const date = luncheonDate(plain(r[SP_C['Event ID']]), events);
      const days = date ? dayNumber(today) - dayNumber(date) : 0;
      return days >= 1 && days <= LATEST_DAYS;
    })
    .slice(0, MAX_PER_RUN);
  if (!due.length) return [];

  const settings = { ...DEFAULTS };
  for (const [k, v] of await sheets.getValues(env, ids.checkin, `${SETTINGS_TAB}!A:B`, opts).catch(() => [])) {
    if (plain(k) && plain(v)) settings[plain(k)] = plain(v);
  }

  // A draft ends with the Gmail signature, so its signer lines come off; a sent email is signed here.
  const SIGNOFF = '{{SIGNER}}\n{{SIGNER_TITLE}}, {{PROVIDER}}';
  let message = settings['Sponsor thank-you message'];
  if (!sending) message = message.split('\n').filter((l) => !/\{\{SIGNER(_TITLE)?\}\}/.test(l)).join('\n').trimEnd();
  else if (!message.includes('{{SIGNER}}')) message += `\n\n${SIGNOFF}`;

  const lockDeps = deps.rosterLock || env?.ROSTER_LOCK ? deps : { ...deps, rosterLock: new RosterLock({}, env, deps) };
  const results = [];
  for (const r of due) {
    const company = plain(r[SP_C.Company]);
    const row = sponsorRowKey(r);
    const sentKey = `sponsor-thanks:${row}`;
    const draftKey = `sponsor-thanks-draft:${row}`;
    try {
      // A draft is waiting in Gmail, or was already sent from there: leave it to the chair.
      if (kv && await kv.get(draftKey)) continue;
      // Already sent, but the Sheet could not be updated that time: only mark it now.
      if (!(kv && await kv.get(sentKey))) {
        const luncheon = plain(r[SP_C.Luncheon]).replace(/\s*\([^)]*\)$/, '').replace(/^the\s+/i, '');
        const map = {
          CONTACT_FIRST: plain(r[SP_C.Contact]).split(/\s+/)[0] || 'there',
          COMPANY: company,
          LUNCHEON: luncheon ? `the ${luncheon}` : 'our monthly luncheon',
          SIGNER: settings['Signed by'],
          SIGNER_TITLE: settings['Signer title'],
          PROVIDER: settings.Provider,
        };
        const id = plain(r[SP_C['Sponsor ID']]);
        await deliver({
          to: normalizeEmail(plain(r[SP_C.Email])),
          replyTo: normalizeEmail(settings['Reply-to email']) || replyTo,
          subject: fill(settings['Sponsor thank-you subject'], map),
          text: fill(message, map),
          nudgeType: 'sponsor_thanks',
          ...(sending ? {} : { signoff: fill(SIGNOFF, map) }),
          ...(!sending && id ? { draftKey: `thanks_${id}` } : {}),
        });
        if (kv) await kv.put(sending ? sentKey : draftKey, now.toISOString(), { expirationTtl: SENT_TTL_SEC });
      }
      const res = await callRosterLock(env, 'sponsor-status', {
        row,
        sponsorId: plain(r[SP_C['Sponsor ID']]),
        ...(sending ? { status: 'Thanked', thanked: today } : { noteAppend: `Thank-you draft saved in Gmail ${today}` }),
      }, lockDeps);
      if (res?.ok === false) throw new Error(res.error || 'sheet');
      results.push({ company, status: sending ? 'thanked' : 'drafted' });
    } catch (err) {
      console.error(`Sponsor thank-you failed for ${company}:`, err?.message || err);
      results.push({ company, status: 'failed' });
    }
  }
  return results;
}
