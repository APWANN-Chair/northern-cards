const DEFAULT_SITE_ORIGIN = 'https://apwann.org';

function addressList(v) {
  return (Array.isArray(v) ? v : String(v ?? '').split(','))
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .join(',');
}

/**
 * Turns the listserv { kind: 'Join' | 'Leave', email, name, token } shape into a plain message;
 * any other message is returned as it is.
 */
function expandListservMessage(msg = {}, env = {}, deps = {}) {
  if (msg.kind !== 'Join' && msg.kind !== 'Leave') return msg;
  const siteOrigin = String(env?.SITE_ORIGIN || deps?.siteOrigin || DEFAULT_SITE_ORIGIN).replace(/\/+$/, '');
  const joining = msg.kind === 'Join';
  const actionUrl = `${siteOrigin}/#${joining ? 'ls-confirm' : 'ls-bye'}=${encodeURIComponent(msg.token || '')}`;
  return {
    to: msg.email,
    subject: joining
      ? 'Confirm your APWA Northern Nevada listserv subscription'
      : 'Confirm leaving the APWA Northern Nevada listserv',
    text: [
      msg.name ? `Hello ${msg.name},` : 'Hello,',
      '',
      `Please confirm your request to ${joining ? 'join' : 'leave'} the APWA Northern Nevada Branch mailing list:`,
      actionUrl,
      '',
      'This confirmation link expires in 7 days. If you did not request this, you can ignore this email.',
    ].join('\n'),
  };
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
      ...(msg.attachments?.length ? { attachments: msg.attachments } : {}),
      ...(msg.inline?.length ? { inline: msg.inline } : {}),
    });

    await post(url, body, deps, 'send');
    return { ok: true, messageId: id };
  };
}

/**
 * Saves a message in the chapter Gmail's Drafts (`op: 'draft-email'`); nothing is sent.
 * `draftKey` makes a retry update the same draft instead of adding a second one.
 */
export function createGmailDrafter(env, deps = {}) {
  const url = String(env?.CHECKIN_URL || '').trim();
  const key = String(env?.DRAFT_API_KEY || '').trim();
  if (!url || !key) return null;

  return async function draftEmail(msg = {}) {
    const to = addressList(msg.to);
    if (!to) throw new Error('Missing valid recipient address');   // the script would fall back to the social media address
    const replyTo = addressList(msg.replyTo);
    return post(url, JSON.stringify({
      op: 'draft-email',
      key,
      to,
      ...(replyTo ? { replyTo } : {}),
      subject: String(msg.subject || ''),
      body: String(msg.text ?? ''),
      ...(msg.signoff ? { signoff: msg.signoff } : {}),   // used only when the account has no Gmail signature
      ...(msg.draftKey ? { eventKey: msg.draftKey } : {}),
      ...(msg.keep ? { keep: true } : {}),   // open an unsent draft again instead of replacing it
    }), deps, 'draft');
  };
}

/**
 * Saves one draft with a whole list in Bcc, or on To for the board (`op: 'bulk-draft'`); nothing is sent.
 * `null` when the script is not set up.
 */
export function createGmailBulkDrafter(env, deps = {}) {
  const url = String(env?.CHECKIN_URL || '').trim();
  const key = String(env?.DRAFT_API_KEY || '').trim();
  const to = String(env?.CHAIR_EMAIL || '').trim();
  if (!url || !key || !to) return null;
  // The script remembers the id, so the retry in post() cannot leave two drafts.
  return ({ line, recipients, subject, text, html, inline, attachments }) => post(url, JSON.stringify({
    op: 'bulk-draft', key, id: crypto.randomUUID(), to, line, bcc: recipients, subject, body: text, htmlBody: html, inline: inline || [], attachments: attachments || [],
  }), deps, 'draft');
}

/** Reads the chapter Gmail signature and the newsletter pictures (`op: 'newsletter-kit'`); `null` when not set up. */
export function createNewsletterKit(env, deps = {}) {
  const url = String(env?.CHECKIN_URL || '').trim();
  const key = String(env?.DRAFT_API_KEY || '').trim();
  if (!url || !key) return null;
  return ({ pictures = false, logos = [] } = {}) => post(url, JSON.stringify({ op: 'newsletter-kit', key, pictures, logos }), deps, 'signature');
}

/** Reads List Sender's saved messages from the chapter's Drive (`op: 'lstmpl-list'`); `null` when it is not set up. */
export function createTemplateReader(env, deps = {}) {
  const url = String(env?.CHECKIN_URL || '').trim();
  const key = String(env?.DRAFT_API_KEY || '').trim();
  if (!url || !key) return null;
  return () => post(url, JSON.stringify({ op: 'lstmpl-list', key }), deps, 'templates');
}

/** Asks the certificate code in the same script (`op: 'cert-*'` in build/certificates.gs); `null` when it is not set up. */
export function createCertificateDesk(env, deps = {}) {
  const url = String(env?.CHECKIN_URL || '').trim();
  const key = String(env?.DRAFT_API_KEY || '').trim();
  if (!url || !key) return null;
  return (op, fields) => post(url, JSON.stringify({ ...fields, op: `cert-${op}`, key }), deps, 'certificates');
}

/** Asks the agenda code in the same script (`op: 'agenda-*'` in build/agenda.gs); `null` when it is not set up. */
export function createAgendaDesk(env, deps = {}) {
  const url = String(env?.CHECKIN_URL || '').trim();
  const key = String(env?.DRAFT_API_KEY || '').trim();
  if (!url || !key) return null;
  return (op, fields) => post(url, JSON.stringify({ ...fields, op: `agenda-${op}`, key }), deps, 'agenda');
}

/** Saves a file in the chapter's Drive through the same script (`op: 'file-invoice'`); `null` when it is not set up. */
export function createInvoiceFiler(env, deps = {}) {
  const url = String(env?.CHECKIN_URL || '').trim();
  const key = String(env?.DRAFT_API_KEY || '').trim();
  const folderId = String(env?.SPONSORS_FOLDER_ID || '').trim();
  if (!url || !key || !folderId) return null;
  return ({ year, filename, data }) => post(url, JSON.stringify({ op: 'file-invoice', key, folderId, year, filename, data }), deps, 'file');
}

/** Saves a sponsor's logo in the chapter's Drive (`op: 'file-logo'`); `null` when it is not set up. */
export function createLogoFiler(env, deps = {}) {
  const url = String(env?.CHECKIN_URL || '').trim();
  const key = String(env?.DRAFT_API_KEY || '').trim();
  const folderId = String(env?.SPONSORS_FOLDER_ID || '').trim();
  if (!url || !key || !folderId) return null;
  return ({ filename, data }) => post(url, JSON.stringify({ op: 'file-logo', key, folderId, filename, data }), deps, 'file');
}

async function post(url, body, deps, what) {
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
    if (data?.ok === true) return data;
    if (data?.ok === false) throw new Error(`Gmail ${what} failed: ${data.error || 'unknown'}`);
  }
  throw new Error(`Gmail ${what} failed: ${problem}`);
}

/** The Worker's email sender: the chapter Gmail, or `null` when it is not set up. */
export function createEmailer(env, deps = {}) {
  return createGmailEmailer(env, deps);
}
