// The board page's Certificates tab. The records, the PDFs and the Gmail drafts stay in the chapter's Google account: this only
// passes the board's requests to the APWA Check-In script (build/certificates.gs), which holds the key.
import { createCertificateDesk } from './gmail.js';

const PERSON = ['name', 'email', 'pdh', 'topic'];
const ROW = ['row', 'rowKey'];
const FIELDS = {
  list: [],
  prepare: ['topic', 'speaker', 'pdh', 'date', 'location'],
  save: [...ROW, ...PERSON],
  add: ['kind', ...PERSON],
  status: [...ROW, 'action'],
  approve: [],   // and rows, below
  make: [],
  reopen: [],
};
const PLAIN = {
  key: 'Certificates are not connected: the APWA Check-In script does not accept the website key.',
  op: 'The APWA Check-In script does not know about certificates yet. It needs its latest update.',
};

/** { status, data } for one request: { do: 'list' | 'prepare' | 'save' | 'add' | 'status' | 'approve' | 'make' | 'reopen', eventId, ...fields }. */
export async function certificateRequest(body, env, deps = {}) {
  const what = String(body?.do || '');
  if (!Object.hasOwn(FIELDS, what)) return { status: 400, data: { ok: false, error: 'Unknown request.' } };
  const eventId = String(body.eventId || '').trim().slice(0, 100);
  if (!eventId && what !== 'list') return { status: 400, data: { ok: false, error: 'Choose a luncheon.' } };
  const ask = createCertificateDesk(env, deps);
  if (!ask) return { status: 503, data: { ok: false, error: PLAIN.key } };
  const fields = { eventId };
  for (const f of FIELDS[what]) {
    const v = body[f];
    if (f === 'rowKey') fields[f] = String(v ?? '').slice(0, 1000);   // compared as it is
    else if (typeof v === 'number') fields[f] = v;
    else fields[f] = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  }
  if (what === 'approve') {
    fields.rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 300).map((r) => ({ row: Number(r?.row) || 0, rowKey: String(r?.rowKey ?? '').slice(0, 1000) }));
  }
  try {
    const account = String(env?.CHAIR_EMAIL || '').trim();   // so "Open Gmail drafts" opens the chapter mailbox
    return { status: 200, data: { ...(await ask(what, fields)), gmailAccount: /@gmail\.com$/i.test(account) ? account : '' } };
  } catch (err) {
    const said = String(err?.message || 'unknown').replace(/^Gmail \w+ failed: /, '');
    return { status: 502, data: { ok: false, error: PLAIN[said] || said } };   // never plain "key": the board page would sign out
  }
}
