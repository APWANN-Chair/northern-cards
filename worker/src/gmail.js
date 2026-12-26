import { createSesEmailer, expandListservMessage } from './ses.js';

function addressList(v) {
  return (Array.isArray(v) ? v : String(v ?? '').split(','))
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .join(',');
}

/**
 * Sends one message from the chapter Gmail through the APWA Check-In web app (`op: 'send-email'` in
 * build/checkin.gs). Returns `null` unless CHECKIN_URL and DRAFT_API_KEY are both set.
 * For individual messages only: Apps Script allows about 100 recipients a day on a regular Gmail account.
 */
export function createGmailEmailer(env, deps = {}) {
  const url = String(env?.CHECKIN_URL || '').trim();
  const key = String(env?.DRAFT_API_KEY || '').trim();
  if (!url || !key) return null;

  return async function sendEmail(rawMsg = {}) {
    const msg = expandListservMessage(rawMsg, env, deps);
    const to = addressList(msg.to);
    if (!to) throw new Error('Missing valid recipient address');
    const cc = addressList(msg.cc);
    const replyTo = addressList(msg.replyTo);
    // The script remembers the id for the day, so the retry below cannot send the message twice.
    const id = crypto.randomUUID();
    const body = JSON.stringify({
      op: 'send-email',
      key,
      id,
      to,
      ...(cc ? { cc } : {}),
      ...(replyTo ? { replyTo } : {}),
      subject: String(msg.subject || ''),
      body: String(msg.text ?? ''),
      ...(msg.html ? { htmlBody: String(msg.html) } : {}),
    });

    const fetchImpl = deps.fetchImpl || globalThis.fetch;
    let problem = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      let data = null;
      try {
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
        });
        // Google answers with an HTML page when the script is briefly unavailable.
        data = await res.json().catch(() => null);
        problem = `HTTP ${res.status}`;
      } catch (err) {
        problem = err?.message || 'network';
      }
      if (data?.ok === true) return { ok: true, messageId: id };
      if (data?.ok === false) throw new Error(`Gmail send failed: ${data.error || 'unknown'}`);
    }
    throw new Error(`Gmail send failed: ${problem}`);
  };
}

/** Amazon SES when its keys are set, otherwise the chapter Gmail, otherwise `null`. */
export function createEmailer(env, deps = {}) {
  return createSesEmailer(env, deps) || createGmailEmailer(env, deps);
}
