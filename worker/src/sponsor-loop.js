import {
  DEFAULT_SPONSOR_FEE,
  SHEET_SPONSORS,
  SP_C,
  SP_HEAD,
  sheetIds,
  sponsorRowKey,
} from './constants.js';
import { makeSponsorInvoice, savedInvoice } from './invoice.js';
import { resolveSendEmail } from './public-forms.js';
import { callRosterLock, RosterLock } from './roster-lock.js';
import { readTab } from './sheets.js';
import { attachSquarePdf, resolveEventsAndVariations, squareFetch } from './square.js';
import { forgetStats } from './stats.js';
import {
  base64UrlDecode,
  base64UrlEncode,
  constantTimeEqual,
  decodeBase64Image,
  isPngBytes,
  jsonResponse,
  normalizeEmail,
  sha256Hex,
  utf8Decode,
  utf8Encode,
} from './utils.js';
import { SITE } from './site.js';

const DEFAULT_LOGO_TTL_MS = 30 * 86400 * 1000;
const DEFAULT_SITE_ORIGIN = SITE;
const MAX_LOGO_BYTES = 200 * 1024;
const MAX_ORIGINAL_BYTES = 10_000_000;
const BOARD_HEADERS = { 'Cache-Control': 'private, no-store' };
const PUBLIC_PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' };

function stripQuote(v) {
  return String(v ?? '').replace(/^'/, '');
}

function withFallbackRosterLock(env, deps) {
  if (deps?.rosterLock || env?.ROSTER_LOCK) return deps;
  return { ...deps, rosterLock: new RosterLock({}, env, deps) };
}

function resolveLogoSecret(env, deps = {}) {
  return String(env?.LOGO_TOKEN_SECRET || deps?.logoTokenSecret || '').trim();
}

/** Square's event names start with the chapter's name, which the emails already say. */
export const shortLuncheon = (name) => String(name || '').trim().replace(/^(the\s+)?(APWA Northern Nevada\s+)?/i, '');

function resolveSiteOrigin(env, deps = {}) {
  return String(env?.SITE_ORIGIN || deps?.siteOrigin || DEFAULT_SITE_ORIGIN).replace(/\/+$/, '');
}

/** A fresh upload link for the board, good for 30 days; '' when uploads are off or the sponsor has no ID yet. */
export async function logoUploadLink(env, deps, { sponsorId, company, eventId }) {
  const secret = resolveLogoSecret(env, deps);
  if (!secret || !sponsorId) return '';
  const token = await signLogoToken(sponsorId, company, eventId, secret);
  return `${resolveSiteOrigin(env, deps)}/sponsor/logo/?token=${encodeURIComponent(token)}`;
}

async function importLogoHmacKey(secret, usage) {
  const raw = String(secret || '').trim();
  if (!raw) throw new Error('LOGO_TOKEN_SECRET is not configured');
  return crypto.subtle.importKey(
    'raw',
    utf8Encode(raw),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage],
  );
}

/**
 * Signs an HMAC-SHA256 self-service sponsor logo upload token (typically 30 days post-luncheon expiry).
 */
export async function signLogoToken(sponsorId, company, eventId, secret, expMs = Date.now() + DEFAULT_LOGO_TTL_MS) {
  const id = String(sponsorId || '').trim();
  if (!id) throw new Error('Invalid sponsorId for logo token');
  const key = await importLogoHmacKey(secret, 'sign');
  const payloadB64 = base64UrlEncode(JSON.stringify({
    typ: 'logo',
    sponsorId: id,
    company: String(company || '').trim(),
    eventId: String(eventId || '').trim(),
    exp: Math.floor(Number(expMs)),
  }));
  const mac = await crypto.subtle.sign('HMAC', key, utf8Encode(payloadB64));
  return `${payloadB64}.${base64UrlEncode(mac)}`;
}

/**
 * Verifies a sponsor logo upload token using constant-time HMAC comparison and expiration check.
 */
export async function verifyLogoToken(token, secret, nowMs = Date.now()) {
  const raw = String(token || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, error: 'malformed_token' };
  }
  const keySecret = String(secret || '').trim();
  if (!keySecret) {
    return { ok: false, error: 'logo_unconfigured' };
  }

  try {
    const key = await importLogoHmacKey(keySecret, 'sign');
    const expectedMac = await crypto.subtle.sign('HMAC', key, utf8Encode(parts[0]));
    if (!constantTimeEqual(parts[1], base64UrlEncode(expectedMac))) {
      return { ok: false, error: 'invalid_signature' };
    }
    const payload = JSON.parse(utf8Decode(base64UrlDecode(parts[0])));
    if (!payload || payload.typ !== 'logo') {
      return { ok: false, error: 'invalid_token' };
    }
    const sponsorId = String(payload.sponsorId || '').trim();
    const exp = Number(payload.exp);
    if (!sponsorId || !Number.isFinite(exp)) {
      return { ok: false, error: 'invalid_token' };
    }
    if (nowMs >= exp) {
      return { ok: false, error: 'expired' };
    }
    return {
      ok: true,
      sponsorId,
      company: String(payload.company || ''),
      eventId: String(payload.eventId || ''),
      exp,
    };
  } catch {
    return { ok: false, error: 'invalid_token' };
  }
}

function splitContactName(contact) {
  const parts = String(contact || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { given: '', family: '' };
  if (parts.length === 1) return { given: parts[0], family: '' };
  return { given: parts[0], family: parts.slice(1).join(' ') };
}

async function resolveSquareLocationId(env, deps) {
  const configured = String(env?.SQUARE_LOCATION_ID || '').trim();
  if (configured) return configured;
  const locRes = await squareFetch(env, '/locations', null, deps);
  const firstId = (locRes.locations || []).find((l) => l?.id)?.id;
  if (!firstId) {
    throw new Error('No Square location found');
  }
  return firstId;
}

async function findOrCreateSquareCustomer(env, { email, company, contact, phone, sponsorId, idempotencyKey }, deps) {
  const searchRes = await squareFetch(
    env,
    '/customers/search',
    {
      query: {
        filter: {
          email_address: { exact: email },
        },
      },
    },
    deps,
  );
  const existing = (searchRes.customers || []).find((c) => c?.id);
  if (existing) return existing.id;

  const { given, family } = splitContactName(contact);
  const createRes = await squareFetch(
    env,
    '/customers',
    {
      idempotency_key: idempotencyKey,
      company_name: company || undefined,
      given_name: given || undefined,
      family_name: family || undefined,
      email_address: email,
      phone_number: phone || undefined,
      reference_id: sponsorId,
    },
    deps,
  );
  const customerId = createRes?.customer?.id;
  if (!customerId) {
    throw new Error('Square customer creation returned no id');
  }
  return customerId;
}

const checkPayableTo = (env) => String(env?.CHECK_PAYABLE_TO || '').trim() || 'APWA Northern Nevada';

const pacific = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(d);

/** The event for a luncheon ID, or null. Also finds the event for a month chosen before it existed (m202703). */
export function findLuncheon(events, eventId) {
  const month = /^m(\d{4})(\d{2})$/.exec(eventId);
  if (!month) return (events || []).find((ev) => ev.id === eventId) || null;
  return (events || []).find((ev) => {
    const start = new Date(ev.start || ev.date || NaN);
    return !Number.isNaN(start.getTime()) && pacific(start).startsWith(`${month[1]}-${month[2]}`);
  }) || null;
}

/** When the luncheon starts, or null. */
export function luncheonStart(events, eventId) {
  const ev = findLuncheon(events, eventId);
  const start = new Date(ev?.start || ev?.date || NaN);
  return Number.isNaN(start.getTime()) ? null : start;
}

/** The luncheon's Pacific date, when it is known and not over; otherwise ''. */
export function luncheonDueDate(events, eventId, nowMs) {
  const start = luncheonStart(events, eventId);
  const date = start ? pacific(start) : '';
  return date >= pacific(new Date(nowMs)) ? date : '';
}

function invoiceDescription(env, { sponsorId, luncheon }) {
  const benefits = String(env?.SPONSOR_BENEFITS || '').split(';').map((s) => s.trim()).filter(Boolean);
  const treasurer = String(env?.TREASURER_EMAIL || '').trim();
  const mailTo = String(env?.CHECK_MAILING_ADDRESS || '').trim();
  return [
    'Monthly APWA Northern Nevada Branch Professional Luncheon Sponsorship',
    ...(luncheon ? [shortLuncheon(luncheon)] : []),
    ...(benefits.length ? ['', 'Your sponsorship includes:', ...benefits.map((b) => `- ${b}`)] : []),
    '',
    'Payment is due on or before the luncheon.',
    `Paying by check? Make it payable to ${checkPayableTo(env)}${mailTo ? ` and mail it to: ${mailTo}` : ''}`,
    ...(treasurer ? [`Questions about this invoice? Contact the APWA Northern Nevada Treasurer: ${treasurer}`] : []),
    'Thank you for your support!',
    '',
    `Sponsor ID: ${sponsorId}`,
  ].join('\n');
}

export async function createAndPublishSquareInvoice(env, {
  sponsorId,
  company,
  contact,
  email,
  phone,
  luncheon,
  amountDollars,
  dueDate,
  invoice = null,
  day,
}, deps) {
  // The same request on the same day gets the same key, so a retry or a second click returns the first invoice.
  // attempt goes up when that first invoice was cancelled in Square, so a new one is made.
  let attempt = 1;
  const idemKey = async (kind, body) => (await sha256Hex(JSON.stringify([kind, sponsorId, day, body, ...(attempt > 1 ? [attempt] : [])]))).slice(0, 40);
  const locationId = await resolveSquareLocationId(env, deps);
  const customerId = await findOrCreateSquareCustomer(
    env,
    { email, company, contact, phone, sponsorId, idempotencyKey: await idemKey('customer', email) },
    deps,
  );

  const amountCents = Math.round(amountDollars * 100);
  const createOrder = async () => {
    const orderRes = await squareFetch(
      env,
      '/orders',
      {
        idempotency_key: await idemKey('order', [amountCents, luncheon]),
        order: {
          location_id: locationId,
          customer_id: customerId,
          reference_id: sponsorId,
          metadata: {
            apwa_sponsor_id: sponsorId,
            apwa_kind: 'sponsor_invoice',
          },
          line_items: [
            {
              name: `APWA Northern Nevada Luncheon Sponsorship${luncheon ? ` — ${shortLuncheon(luncheon)}` : ''}`,
              quantity: '1',
              base_price_money: {
                amount: amountCents,
                currency: 'USD',
              },
            },
          ],
        },
      },
      deps,
    );

    const orderId = orderRes?.order?.id;
    if (!orderId) {
      throw new Error('Square order creation returned no id');
    }
    return orderId;
  };

  const create = async (number, orderId) => squareFetch(
    env,
    '/invoices',
    {
      idempotency_key: await idemKey('invoice', [orderId, number, dueDate]),
      invoice: {
        ...(number ? { invoice_number: number } : {}),
        location_id: locationId,
        order_id: orderId,
        primary_recipient: { customer_id: customerId },
        payment_requests: [
          {
            request_type: 'BALANCE',
            due_date: dueDate,
            automatic_payment_source: 'NONE',
          },
        ],
        delivery_method: 'SHARE_MANUALLY',
        title: `APWA Northern Nevada Sponsorship${luncheon ? ` — ${shortLuncheon(luncheon)}` : ''}`,
        // Not custom_fields: Square refuses those without a paid Invoices Plus plan. Payments are matched by invoice ID.
        description: invoiceDescription(env, { sponsorId, luncheon }),
        accepted_payment_methods: {
          card: true,
          square_gift_card: false,
          bank_account: true,
          buy_now_pay_later: false,
        },
      },
    },
    deps,
  );
  // Square refuses a number it has seen before (a sponsor invoiced again): add -2, -3, then let Square pick its own.
  const createInvoice = async (orderId) => {
    for (const number of invoice ? [invoice.number, `${invoice.number}-2`, `${invoice.number}-3`, ''] : ['']) {
      try {
        const draft = (await create(number, orderId))?.invoice;
        if (!draft?.id) throw new Error('Square invoice creation returned no id');
        return draft;
      } catch (err) {
        if (!number || !/returned 4(00|09)\b/.test(err?.message)) throw err;
      }
    }
  };

  let orderId;
  let draftInvoice;
  for (; attempt <= 5; attempt++) {
    orderId = await createOrder();
    draftInvoice = await createInvoice(orderId);
    // Square answers a repeated request with its first answer, even if that invoice was cancelled since: look at it now.
    const now = await squareFetch(env, `/invoices/${encodeURIComponent(draftInvoice.id)}`, null, deps).catch(() => null);
    if (now?.invoice?.status !== 'CANCELED') break;
    draftInvoice = null;
  }
  if (!draftInvoice) throw new Error('The Square invoices for this sponsor made today were all cancelled. Try again tomorrow.');

  const pubRes = await squareFetch(
    env,
    `/invoices/${encodeURIComponent(draftInvoice.id)}/publish`,
    {
      version: draftInvoice.version ?? 0,
      idempotency_key: await idemKey('publish', draftInvoice.id),
    },
    deps,
  );

  const published = pubRes?.invoice || draftInvoice;
  if (invoice?.attachment.mimeType === 'application/pdf') {
    await attachSquarePdf(env, draftInvoice.id, { ...invoice.attachment, description: 'APWA Northern Nevada invoice' }, deps)
      .catch((err) => console.warn('Invoice PDF not added to the Square invoice:', err?.message || err));
  }
  return {
    orderId,
    customerId,
    invoiceId: published.id || draftInvoice.id,
    publicUrl: published.public_url || '',
  };
}

function computeLogoExpMs(eventMeta, bodyDate, nowMs) {
  const raw = bodyDate || eventMeta?.start || eventMeta?.date || '';
  const parsed = raw ? Date.parse(String(raw)) : NaN;
  const baseMs = Number.isFinite(parsed) ? parsed : nowMs;
  return baseMs + DEFAULT_LOGO_TTL_MS;
}

// Kept with each logo, to find it again for the company's next sponsorship (logo-library.js).
const logoCompany = (company) => stripQuote(company).trim().slice(0, 120);

function slugifyLogo(company, sponsorId) {
  const compSlug = String(company || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const idSlug = String(sponsorId || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '')
    .slice(0, 24);
  if (compSlug && idSlug) return `${compSlug}-${idSlug}`;
  return compSlug || idSlug || 'sponsor';
}

/**
 * POST /api/board/sponsors/confirm:
 * Confirms a sponsor via Square Invoice or Check, assigns immutable `SP-<8-hex>` Sponsor ID if missing,
 * mints a 30-day post-luncheon Logo Upload URL, updates Sheet via RosterLock, and emails confirmation.
 */
export async function handlePostBoardSponsorConfirm(request, auth, env, deps = {}) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON body' }, 400, BOARD_HEADERS);
  }

  const rowKey = String(body?.rowKey || body?.row || '').trim();
  const reqSponsorId = String(body?.sponsorId || '').trim();
  if (!rowKey && !reqSponsorId) {
    return jsonResponse({ ok: false, error: 'Missing sponsor identifier' }, 400, BOARD_HEADERS);
  }

  const paymentMethod = String(body?.paymentMethod || '').trim().toLowerCase();
  if (paymentMethod !== 'square' && paymentMethod !== 'check') {
    return jsonResponse({ ok: false, error: 'Invalid paymentMethod' }, 400, BOARD_HEADERS);
  }

  const defaultFee = Number(env?.SPONSOR_FLAT_FEE || DEFAULT_SPONSOR_FEE);
  const amount = body?.amount !== undefined && body?.amount !== null && body?.amount !== ''
    ? Number(body.amount)
    : defaultFee;
  if (!Number.isFinite(amount) || amount <= 0) {
    return jsonResponse({ ok: false, error: 'Invalid amount' }, 400, BOARD_HEADERS);
  }

  // No logo upload set up yet: confirm anyway, and ask for the logo by email instead of sending a link.
  const logoSecret = resolveLogoSecret(env, deps);

  if (paymentMethod === 'square' && !env?.SQUARE_TOKEN) {
    return jsonResponse({ ok: false, error: 'square_unconfigured' }, 503, BOARD_HEADERS);
  }

  const ids = sheetIds(env);
  const rows = await readTab(env, ids.sponsors, `${SHEET_SPONSORS}!A:N`, deps);

  let matchedRow = null;
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i].slice();
    while (r.length < SP_HEAD.length) r.push('');
    const colId = stripQuote(r[SP_C['Sponsor ID']]).trim();
    if (reqSponsorId && colId && (colId === reqSponsorId || colId.split('|').includes(reqSponsorId))) {
      matchedRow = r;
      break;
    }
    if (rowKey && sponsorRowKey(r) === rowKey) {
      matchedRow = r;
      break;
    }
  }

  if (!matchedRow) {
    return jsonResponse({ ok: false, error: 'missing' }, 404, BOARD_HEADERS);
  }

  const company = stripQuote(matchedRow[SP_C.Company]).trim();
  const contact = stripQuote(matchedRow[SP_C.Contact]).trim();
  const email = normalizeEmail(stripQuote(matchedRow[SP_C.Email]));
  const phone = stripQuote(matchedRow[SP_C.Phone]).trim();
  const luncheon = stripQuote(matchedRow[SP_C.Luncheon]).trim();
  const eventId = stripQuote(matchedRow[SP_C['Event ID']]).trim();
  const existingSponsorId = stripQuote(matchedRow[SP_C['Sponsor ID']]).trim();
  // Made from the row, so trying again after a failure uses the same ID (and the same Square invoice).
  const resolvedSponsorId = existingSponsorId || `SP-${(await sha256Hex(sponsorRowKey(matchedRow))).slice(0, 8)}`;
  const resolvedRowKey = rowKey || sponsorRowKey(matchedRow);

  if (paymentMethod === 'square' && stripQuote(matchedRow[SP_C['Invoice ID']]).trim()) {
    return jsonResponse({ ok: false, error: 'already_invoiced' }, 409, BOARD_HEADERS);
  }
  if (paymentMethod === 'square' && !email) {
    return jsonResponse({ ok: false, error: 'Missing sponsor email for Square invoice' }, 400, BOARD_HEADERS);
  }

  const nowMs = typeof deps.nowMs === 'number' ? deps.nowMs : Date.now();
  const { events } = await resolveEventsAndVariations(env, deps).catch(() => ({ events: [] }));
  const eventMeta = (events || []).find((e) => String(e.id) === eventId) || null;
  const dueDate = String(body?.dueDate || '').trim()
    || luncheonDueDate(events, eventId, nowMs)
    || new Date(nowMs + 14 * 86400 * 1000).toISOString().slice(0, 10);
  const expMs = computeLogoExpMs(eventMeta, body?.eventDate, nowMs);
  const logoToken = logoSecret ? await signLogoToken(resolvedSponsorId, company, eventId, logoSecret, expMs) : '';
  const logoUploadUrl = logoToken ? `${resolveSiteOrigin(env, deps)}/sponsor/logo/?token=${encodeURIComponent(logoToken)}` : '';

  let invoiceId = '';
  let publicUrl = '';
  let lockPayload;
  // The chapter's own invoice, filled in: attached to the email, and to the Square invoice when there is one.
  let invoice = null;
  if (email && env?.INVOICE_TEMPLATE_ID) {
    try {
      invoice = await makeSponsorInvoice(env, withFallbackRosterLock(env, deps), {
        notes: matchedRow[SP_C.Notes], sponsorId: resolvedSponsorId, contact, company, amount, eventId, nowMs, luncheonStart: luncheonStart(events, eventId),
      });
    } catch (err) {
      console.warn('Sponsor invoice not made:', err?.message || err);
    }
  }

  const invoiceNote = invoice ? `; Invoice ${invoice.number}` : '';
  if (paymentMethod === 'square') {
    try {
      const sq = await createAndPublishSquareInvoice(
        env,
        {
          sponsorId: resolvedSponsorId,
          company,
          contact,
          email,
          phone,
          luncheon,
          amountDollars: amount,
          dueDate,
          invoice,
          day: pacific(new Date(nowMs)),
        },
        deps,
      );
      invoiceId = sq.invoiceId;
      publicUrl = sq.publicUrl;
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || 'square_invoice_failed' }, 502, BOARD_HEADERS);
    }

    lockPayload = {
      row: resolvedRowKey,
      sponsorId: resolvedSponsorId,
      invoiceId,
      status: 'Confirmed',
      amount,
      noteAppend: `Square invoice sent${invoiceNote}`,
      updatedBy: auth.email,
    };
  } else {
    lockPayload = {
      row: resolvedRowKey,
      sponsorId: resolvedSponsorId,
      status: 'Confirmed',
      amount,
      noteAppend: `Paying by check${invoiceNote}`,
      updatedBy: auth.email,
    };
  }

  const lockRes = await callRosterLock(env, 'sponsor-status', lockPayload, withFallbackRosterLock(env, deps));
  if (lockRes?.ok === false) {
    return jsonResponse(lockRes, lockRes.status || 400, BOARD_HEADERS);
  }

  const logoOnFile = /^https:/i.test(lockRes?.logo || '') ? lockRes.logo : '';
  await forgetStats(env, deps);

  const sendEmail = resolveSendEmail(env, deps);
  let emailSent = false;
  if (sendEmail && email) {
    const replyTo = String(env?.TREASURER_EMAIL || env?.CHAIR_EMAIL || auth.email || '').trim();
    const checkAddress = String(env?.CHECK_MAILING_ADDRESS || '').trim();
    const greeting = contact ? `Hello ${contact},` : 'Hello,';
    const subject = `APWA Northern Nevada Sponsorship Confirmed${luncheon ? ` — ${shortLuncheon(luncheon)}` : ''}`;
    const paymentLines = paymentMethod === 'square'
      ? [
        ...(invoice ? [`Your invoice (${invoice.number}) is attached.`] : []),
        `Sponsorship Amount: $${amount.toFixed(2)}`,
        `Pay online via Square Invoice: ${publicUrl || '(see attached invoice)'}`,
      ]
      : [
        ...(invoice ? [`Your invoice (${invoice.number}) is attached.`] : []),
        `Sponsorship Amount: $${amount.toFixed(2)}`,
        `Please make checks payable to "${checkPayableTo(env)}" and mail to:`,
        checkAddress || '(Mailing address will be provided separately by our Treasurer)',
      ];

    const text = [
      greeting,
      '',
      `Thank you${company ? ` to ${company}` : ''} for sponsoring ${luncheon ? `the APWA Northern Nevada ${shortLuncheon(luncheon)}` : 'APWA Northern Nevada'}!`,
      `Sponsor ID: ${resolvedSponsorId}`,
      '',
      ...paymentLines,
      '',
      ...(logoOnFile && logoUploadUrl
        ? ['We will use the logo we have on file:', logoOnFile, '', 'To use a different one, upload it here (PNG, JPG or SVG):', logoUploadUrl]
        : logoOnFile
        ? ['We will use the logo we have on file:', logoOnFile]
        : logoUploadUrl
        ? ['Please upload your company logo (PNG, JPG or SVG) for the event flyer and newsletter:', logoUploadUrl]
        : ['Please reply to this email with your company logo (PNG) for the event flyer and newsletter.']),
      '',
      'Thank you,',
      'APWA Northern Nevada Branch',
    ].join('\n');

    try {
      await sendEmail({ to: email, cc: String(env?.SPONSOR_CC_EMAIL || '').trim(), replyTo, subject, text, ...(invoice ? { attachments: [invoice.attachment] } : {}) });
      emailSent = true;
    } catch (err) {
      console.warn('Sponsor confirmation email failed:', err?.message || err);
    }
  }

  return jsonResponse({
    ok: true,
    sponsorId: resolvedSponsorId,
    company,
    eventId,
    paymentMethod,
    amount,
    status: 'Confirmed',
    logoUploadUrl,
    ...(logoOnFile ? { logo: logoOnFile } : {}),
    ...(invoiceId ? { invoiceId, publicUrl } : {}),
    ...(invoice ? { invoiceNumber: invoice.number, ...(invoice.problem ? { invoiceProblem: invoice.problem } : {}) } : {}),
    emailSent,
  }, 200, BOARD_HEADERS);
}

/**
 * GET /api/public/sponsor/logo?token=...: validates token and returns sponsor metadata.
 */
export async function handlePublicSponsorLogoGet(request, env, deps = {}) {
  const secret = resolveLogoSecret(env, deps);
  if (!secret) {
    return jsonResponse({ ok: false, error: 'logo_unconfigured' }, 503, PUBLIC_PRIVATE_HEADERS);
  }
  const url = new URL(request.url);
  const token = String(url.searchParams.get('token') || '').trim();
  const nowMs = typeof deps.nowMs === 'number' ? deps.nowMs : Date.now();
  const verified = await verifyLogoToken(token, secret, nowMs);
  if (!verified.ok) {
    return jsonResponse({ ok: false, error: verified.error || 'invalid_token' }, 401, PUBLIC_PRIVATE_HEADERS);
  }

  return jsonResponse({
    ok: true,
    company: verified.company,
    eventId: verified.eventId,
    sponsorId: verified.sponsorId,
  }, 200, PUBLIC_PRIVATE_HEADERS);
}

/**
 * POST /api/public/sponsor/logo?token=...: validates client-resized PNG (<=200KB, strict PNG magic bytes),
 * stores it in KV (`logo:${slug}`), and saves its public address in the Logo column via RosterLock.
 */
export async function handlePublicSponsorLogoPost(request, env, deps = {}) {
  const secret = resolveLogoSecret(env, deps);
  if (!secret) {
    return jsonResponse({ ok: false, error: 'logo_unconfigured' }, 503, PUBLIC_PRIVATE_HEADERS);
  }

  const url = new URL(request.url);
  const token = String(url.searchParams.get('token') || '').trim();
  const nowMs = typeof deps.nowMs === 'number' ? deps.nowMs : Date.now();
  const verified = await verifyLogoToken(token, secret, nowMs);
  if (!verified.ok) {
    return jsonResponse({ ok: false, error: verified.error || 'invalid_token' }, 401, PUBLIC_PRIVATE_HEADERS);
  }

  const contentType = String(request.headers.get('Content-Type') || '').toLowerCase();
  let bytes;
  if (contentType.includes('application/json')) {
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ ok: false, error: 'Invalid JSON body' }, 400, PUBLIC_PRIVATE_HEADERS);
    }
    const rawB64 = body?.pngBase64 ?? body?.logo ?? body?.data ?? '';
    const decoded = decodeBase64Image(rawB64, MAX_LOGO_BYTES);
    if (!decoded.ok) {
      return jsonResponse({ ok: false, error: decoded.error || 'invalid_png' }, 400, PUBLIC_PRIVATE_HEADERS);
    }
    bytes = decoded.bytes;
  } else {
    const buf = await request.arrayBuffer().catch(() => new ArrayBuffer(0));
    bytes = new Uint8Array(buf);
  }

  if (bytes.byteLength === 0) {
    return jsonResponse({ ok: false, error: 'empty_file' }, 400, PUBLIC_PRIVATE_HEADERS);
  }
  if (bytes.byteLength > MAX_LOGO_BYTES) {
    return jsonResponse({ ok: false, error: 'file_too_large' }, 400, PUBLIC_PRIVATE_HEADERS);
  }
  if (!isPngBytes(bytes)) {
    return jsonResponse({ ok: false, error: 'invalid_png' }, 400, PUBLIC_PRIVATE_HEADERS);
  }

  if (!env?.APWA_KV) {
    return jsonResponse({ ok: false, error: 'logo_unconfigured' }, 503, PUBLIC_PRIVATE_HEADERS);
  }

  const slug = slugifyLogo(verified.company, verified.sponsorId);
  await env.APWA_KV.delete(`logo-original:${slug}`);   // the page sends the new original next
  await env.APWA_KV.put(`logo:${slug}`, bytes, { metadata: { company: logoCompany(verified.company), at: nowMs } });
  // The version makes a replaced logo show at once.
  const logoUrl = `${resolveSiteOrigin(env, deps)}/api/public/logos/${slug}.png?v=${nowMs.toString(36)}`;

  const lockRes = await callRosterLock(
    env,
    'sponsor-status',
    {
      sponsorId: verified.sponsorId,
      logo: logoUrl,
    },
    withFallbackRosterLock(env, deps),
  );
  if (lockRes?.ok === false) {
    return jsonResponse(lockRes, lockRes.status || 400, PUBLIC_PRIVATE_HEADERS);
  }

  return jsonResponse({
    ok: true,
    logoUrl,
  }, 200, PUBLIC_PRIVATE_HEADERS);
}

/** POST /api/public/sponsor/logo/original?token=...&name=...: the logo file as supplied, for print. Only the board can download it. */
export async function handlePublicSponsorLogoOriginal(request, env, deps = {}) {
  const url = new URL(request.url);
  const nowMs = typeof deps.nowMs === 'number' ? deps.nowMs : Date.now();
  const verified = await verifyLogoToken(url.searchParams.get('token'), resolveLogoSecret(env, deps), nowMs);
  if (!verified.ok) return jsonResponse({ ok: false, error: verified.error }, 401, PUBLIC_PRIVATE_HEADERS);
  const ext = /\.(png|jpe?g|webp|svg)$/i.exec(url.searchParams.get('name') || '')?.[1]?.toLowerCase();
  if (!ext) return jsonResponse({ ok: false, error: 'file' }, 400, PUBLIC_PRIVATE_HEADERS);
  if (Number(request.headers.get('Content-Length') || 0) > MAX_ORIGINAL_BYTES) {
    return jsonResponse({ ok: false, error: 'file_too_large' }, 400, PUBLIC_PRIVATE_HEADERS);
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.byteLength || bytes.byteLength > MAX_ORIGINAL_BYTES) {
    return jsonResponse({ ok: false, error: bytes.byteLength ? 'file_too_large' : 'empty_file' }, 400, PUBLIC_PRIVATE_HEADERS);
  }
  await env.APWA_KV.put(`logo-original:${slugifyLogo(verified.company, verified.sponsorId)}`, bytes, { metadata: { ext, company: logoCompany(verified.company), at: nowMs } });
  return jsonResponse({ ok: true }, 200, PUBLIC_PRIVATE_HEADERS);
}

/** GET /api/board/sponsors/logo?slug=...: downloads the original file, or the board's copy when there is no original. */
export async function handleGetBoardSponsorLogo(url, env) {
  const slug = /^[a-z0-9-]{1,80}$/.exec(url.searchParams.get('slug') || '')?.[0];
  const original = slug ? await env.APWA_KV.getWithMetadata(`logo-original:${slug}`, 'arrayBuffer') : null;
  const bytes = original?.value || (slug ? await env.APWA_KV.get(`logo:${slug}`, 'arrayBuffer') : null);
  if (!bytes) return jsonResponse({ ok: false, error: 'missing' }, 404, BOARD_HEADERS);
  const ext = original?.value ? original.metadata?.ext || 'png' : 'png';
  // Always a download, never shown: an SVG from outside could carry a script.
  return new Response(bytes, {
    headers: { ...BOARD_HEADERS, 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `attachment; filename="${slug}.${ext}"` },
  });
}

/** Cancels an unpaid Square invoice; true when it is cancelled or gone, false when money was received or refunded on it. */
export async function cancelSquareInvoice(env, invoiceId, deps = {}) {
  const path = `/invoices/${encodeURIComponent(invoiceId)}`;
  let invoice;
  try {
    ({ invoice } = await squareFetch(env, path, null, deps));
  } catch (err) {
    if (/returned 404\b/.test(err?.message)) return true;
    throw err;
  }
  if (['CANCELED', 'FAILED'].includes(invoice?.status)) return true;
  if (!['UNPAID', 'SCHEDULED'].includes(invoice?.status)) return false;
  await squareFetch(env, `${path}/cancel`, { version: invoice.version }, deps);
  return true;
}

/** GET /api/board/sponsors/invoice?number=26/27-04: downloads the invoice that was emailed. */
export async function handleGetBoardSponsorInvoice(url, env) {
  const saved = await savedInvoice(env, url.searchParams.get('number'));
  if (!saved) return jsonResponse({ ok: false, error: 'missing' }, 404, BOARD_HEADERS);
  return new Response(saved.bytes, {
    headers: { ...BOARD_HEADERS, 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `attachment; filename="${saved.filename}"` },
  });
}

/** GET /api/public/logos/<slug>.png: an uploaded sponsor logo (public: flyers, table tents, newsletter). */
export async function handlePublicLogoImage(request, env) {
  const slug = /^\/api\/public\/logos\/([a-z0-9-]{1,80})\.png$/.exec(new URL(request.url).pathname)?.[1];
  const bytes = slug ? await env?.APWA_KV?.get(`logo:${slug}`, 'arrayBuffer') : null;
  if (!bytes) return jsonResponse({ ok: false, error: 'Not found' }, 404);
  return new Response(bytes, {
    headers: { 'Content-Type': 'image/png', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=86400' },
  });
}
