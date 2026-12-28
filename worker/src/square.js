import { callRosterLock } from './roster-lock.js';
import { base64Encode, base64UrlDecode, constantTimeEqual, jsonResponse, utf8Encode } from './utils.js';

const SQUARE_VERSION = '2025-01-23';
const DEFAULT_EVENTS_JSON_URL = 'https://apwann-chair.github.io/northern-cards/events.json';

export function squareBaseUrl(env = {}) {
  return String(env.SQUARE_ENV || '').toLowerCase() === 'sandbox'
    ? 'https://connect.squareupsandbox.com/v2'
    : 'https://connect.squareup.com/v2';
}

/**
 * Verifies Square's `x-square-hmacsha256-signature` header using WebCrypto HMAC-SHA256.
 * Square signs `webhookUrl + rawBody` using the webhook signature key.
 */
export async function verifySquareSignature(rawBody, signatureHeader, webhookUrl, signatureKey) {
  if (!rawBody || !signatureHeader || !webhookUrl || !signatureKey) {
    return false;
  }
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      utf8Encode(signatureKey),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const mac = await crypto.subtle.sign('HMAC', key, utf8Encode(`${webhookUrl}${rawBody}`));
    const expectedB64 = base64Encode(mac);
    return constantTimeEqual(expectedB64, String(signatureHeader).trim());
  } catch {
    return false;
  }
}

function hasVariation(eventVariationMap, catalogObjectId) {
  if (!eventVariationMap || !catalogObjectId) return false;
  if (eventVariationMap instanceof Map) return eventVariationMap.has(catalogObjectId);
  return Object.prototype.hasOwnProperty.call(eventVariationMap, catalogObjectId);
}

function getVariationEvent(eventVariationMap, catalogObjectId) {
  if (!eventVariationMap || !catalogObjectId) return null;
  if (eventVariationMap instanceof Map) return eventVariationMap.get(catalogObjectId) || null;
  return eventVariationMap[catalogObjectId] || null;
}

function variationMapSize(eventVariationMap) {
  if (!eventVariationMap) return 0;
  if (eventVariationMap instanceof Map) return eventVariationMap.size;
  return Object.keys(eventVariationMap).length;
}

/**
 * Admits ONLY paid/confirmed ticket orders or explicit `$0` comp orders:
 * - Admits `state === 'COMPLETED'`
 * - Admits confirmed tender (`status === 'COMPLETED'` or `card_details.status === 'CAPTURED'`)
 * - Admits explicit `$0` comp (`total_money.amount === 0 && state !== 'CANCELED'`)
 * - Strictly EXCLUDES unpaid `OPEN` carts and `DRAFT`/`CANCELED` orders
 * - Strictly EXCLUDES Square Invoice-backed orders (`source.name` matching invoice,
 *   `metadata.apwa_sponsor_id`, invoice tender, or variations outside `eventVariationMap`)
 */
export function isPaidTicketOrder(order, eventVariationMap) {
  if (!order || typeof order !== 'object') return false;
  if (order.state === 'CANCELED' || order.state === 'DRAFT') return false;

  // Exclude Square Invoice-backed orders (e.g. sponsorships).
  if (/invoice/i.test(String(order.source?.name || ''))) return false;
  if (order.metadata && (order.metadata.apwa_sponsor_id || order.metadata.sponsor_id || order.metadata.invoice_id)) {
    return false;
  }
  if ((order.tenders || []).some((t) => /invoice/i.test(String(t?.type || '')) || !!t?.invoice_id)) {
    return false;
  }

  // Must match at least one known event ticket variation when variation map is supplied.
  if (eventVariationMap && variationMapSize(eventVariationMap) > 0) {
    const matchesEvent = (order.line_items || []).some((li) => hasVariation(eventVariationMap, li.catalog_object_id));
    if (!matchesEvent) return false;
  }

  const hasCompletedTender = (order.tenders || []).some(
    (t) => t?.status === 'COMPLETED' || t?.card_details?.status === 'CAPTURED',
  );
  const isCompleted = order.state === 'COMPLETED';
  const isZeroComp = Boolean(
    order.total_money
    && typeof order.total_money.amount === 'number'
    && order.total_money.amount === 0
    && order.state !== 'CANCELED',
  );

  return isCompleted || hasCompletedTender || isZeroComp;
}

// ---- Line-item parsing & seat splitting (compatible with build/attendees.mjs & build/seats.mjs) ----

const EMAIL_OK = (s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(s || '').trim());

export function pickEmail(fields, recipient = {}, customer = {}, payment = {}) {
  const f = (fields || []).find(([l, v]) => /e-?mail/i.test(l) && EMAIL_OK(v));
  if (f) return { email: f[1].trim(), from: 'form' };
  if (EMAIL_OK(recipient.email_address)) return { email: recipient.email_address.trim(), from: 'recipient' };
  if (EMAIL_OK(customer.email_address)) return { email: customer.email_address.trim(), from: 'customer' };
  if (EMAIL_OK(payment.buyer_email_address)) return { email: payment.buyer_email_address.trim(), from: 'payment' };
  return { email: '', from: 'none' };
}

export function splitNames(s) {
  return String(s || '')
    .split(/\s*(?:,|;|\n|&|\band\b|\+)\s*/i)
    .map((x) => x.trim())
    .filter((x) => /[a-z]/i.test(x) && !/^(n\/?a|none|no|na|tbd)$/i.test(x));
}

export function splitSeats(reg) {
  const names = splitNames(reg.extra);
  const seats = Math.max(1, Math.floor(reg.qty) || 1);
  const payer = reg.buyer || (reg.name === '(no name)' ? '' : reg.name);
  const over = names.slice(seats - 1);
  const notes = [
    seats > 1 ? `Paid for ${seats} seats` : '',
    over.length ? `Also listed, no paid seat: ${over.join(', ')}` : '',
    reg.other,
  ];
  const out = [{ ...reg, extra: '', qty: 1, other: notes.filter(Boolean).join('; ') }];
  for (let k = 1; k < seats; k++) {
    out.push({
      ...reg,
      id: `${reg.id}+${k}`,
      name: names[k - 1] || `Guest ${k} of ${payer || 'unnamed buyer'}`,
      extra: '',
      qty: 1,
      buyer: payer,
      guest: true,
      dietary: '',
      other: reg.dietary ? `Dietary note on this order: ${reg.dietary}` : '',
    });
  }
  return out;
}

export function extractLineFields(li) {
  const out = [];
  const add = (label, value) => {
    const l = String(label || '').trim();
    const v = String(value ?? '').trim();
    if (l || v) out.push([l, v]);
  };
  for (const line of String(li.note || '').split(/\r?\n|;\s*(?=[A-Z][^:]{2,40}:)/)) {
    const m = /^\s*([^:]{2,60}):\s*(.*)$/.exec(line);
    if (m) add(m[1], m[2]);
    else if (line.trim()) add('', line);
  }
  for (const mod of li.modifiers || []) {
    const m = /^\s*([^:]{2,60}):\s*(.*)$/.exec(mod.name || '');
    if (m) add(m[1], m[2]);
    else add('Option', mod.name);
  }
  for (const [k, v] of Object.entries(li.metadata || {})) add(k, v);
  return out;
}

const pickField = (fields, re) => fields
  .filter(([l]) => re.test(l))
  .map(([, v]) => v)
  .filter(Boolean)
  .join('; ');

export async function squareFetch(env, path, body, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const res = await fetchImpl(`${squareBaseUrl(env)}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${env.SQUARE_TOKEN || ''}`,
      'Square-Version': SQUARE_VERSION,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const code = data?.errors?.[0]?.code || '';
    const err = new Error(`Square ${path.split('?')[0]} returned ${res.status}${code ? ` ${code}` : ''}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/** Uploads a picture and makes it the item's main one. */
export async function setSquarePicture(env, itemId, { bytes, type, name }, deps = {}) {
  const form = new FormData();
  form.append('request', JSON.stringify({
    idempotency_key: crypto.randomUUID(), object_id: itemId, is_primary: true,
    image: { type: 'IMAGE', id: '#picture', image_data: { name, caption: name } },
  }));
  form.append('file', new File([bytes], type === 'image/jpeg' ? 'headshot.jpg' : 'headshot.png', { type }));
  const res = await (deps.fetchImpl || globalThis.fetch)(`${squareBaseUrl(env)}/catalog/images`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.SQUARE_TOKEN || ''}`, 'Square-Version': SQUARE_VERSION },
    body: form,
  });
  if (!res.ok) {
    const code = (await res.json().catch(() => ({})))?.errors?.[0]?.code || '';
    throw new Error(`Square /catalog/images returned ${res.status}${code ? ` ${code}` : ''}`);
  }
}

/** Adds a PDF to a Square invoice; the customer can open it on the payment page. */
export async function attachSquarePdf(env, invoiceId, { filename, data, description }, deps = {}) {
  const form = new FormData();
  form.append('request', JSON.stringify({ idempotency_key: crypto.randomUUID(), description }));
  form.append('file', new File([base64UrlDecode(data)], filename, { type: 'application/pdf' }));
  const res = await (deps.fetchImpl || globalThis.fetch)(`${squareBaseUrl(env)}/invoices/${encodeURIComponent(invoiceId)}/attachments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.SQUARE_TOKEN || ''}`, 'Square-Version': SQUARE_VERSION },
    body: form,
  });
  if (!res.ok) throw new Error(`Square attachment returned ${res.status}`);
}

/** The luncheons listed on the site, or null when the list cannot be read. */
async function fetchListedEvents(env, fetchImpl) {
  if (typeof fetchImpl !== 'function') return null;
  try {
    const res = await fetchImpl(env?.EVENTS_JSON_URL || DEFAULT_EVENTS_JSON_URL, { headers: { Accept: 'application/json' } });
    if (!res?.ok) return null;
    const data = await res.json();
    const list = Array.isArray(data) ? data : data?.events;
    if (!Array.isArray(list)) return null;
    return list
      .filter((e) => e && e.id)
      .map((e) => ({ id: e.id, name: e.name || '', when: e.when || '', start: e.start || '', end: e.end || '' }));
  } catch {
    return null;
  }
}

/**
 * The luncheons to sync and their ticket types. The site's list leads, so a new luncheon is picked up. The KV copy is for when it
 * cannot be read, and keeps a luncheon hidden in Square (to close registration) syncing until it is over.
 * noTickets: luncheons whose ticket types are not known, such as a deleted item. Their attendees must be left as they are.
 */
export async function resolveEventsAndVariations(env, deps = {}) {
  let events = deps.events;
  const hidden = new Set();
  const saveList = async () => {
    const text = JSON.stringify(events);
    if (await env.APWA_KV.get('roster:events').catch(() => null) !== text) await env.APWA_KV.put('roster:events', text);
  };
  if (events === undefined) {
    events = await fetchListedEvents(env, deps.fetchImpl || globalThis.fetch);
    const cached = env?.APWA_KV ? await env.APWA_KV.get('roster:events', 'json').catch(() => null) : null;
    if (!events) {
      events = Array.isArray(cached) ? cached : [];
    } else if (env?.APWA_KV) {
      const onSite = new Set(events.map((ev) => ev.id));
      for (const ev of Array.isArray(cached) ? cached : []) {
        if (ev?.id && !onSite.has(ev.id) && Date.parse(ev.end) > Date.now() - 86400e3) {
          hidden.add(ev.id);
          events.push(ev);
        }
      }
      if (hidden.size) events.sort((a, b) => String(a.start).localeCompare(String(b.start)));
      if (events.length) await saveList();
    }
  }
  events = events || [];

  if (deps.eventVariationMap) {
    return { events, eventVariationMap: deps.eventVariationMap, noTickets: new Set() };
  }

  const map = new Map();
  const listed = new Set(events.map((ev) => ev.id));
  if (env?.APWA_KV) {
    const cachedMap = await env.APWA_KV.get('square:variation_map', 'json').catch(() => null);
    if (cachedMap && typeof cachedMap === 'object') {
      for (const [k, v] of Object.entries(cachedMap)) if (listed.has(v)) map.set(k, v);
    }
  }
  const known = new Set(map.values());
  const unknown = events.filter((ev) => !known.has(ev.id));
  if (unknown.length && env?.SQUARE_TOKEN) {
    const cachedCount = map.size;
    for (const ev of unknown) {
      let obj;
      try {
        obj = (await squareFetch(env, `/catalog/object/${encodeURIComponent(ev.id)}`, null, deps)).object;
      } catch (err) {
        if (err.status !== 404) throw err;
        console.warn(`Luncheon ${ev.id} is not in Square any more; skipped`);
        if (hidden.has(ev.id)) {   // gone from the site and from Square
          events = events.filter((x) => x !== ev);
          await saveList();
        }
        continue;
      }
      for (const v of obj?.item_data?.variations || []) {
        map.set(v.id, ev.id);
      }
    }
    if (env?.APWA_KV && map.size > cachedCount) {
      await env.APWA_KV.put('square:variation_map', JSON.stringify(Object.fromEntries(map)), { expirationTtl: 3600 });
    }
  }
  const mapped = new Set(map.values());
  return { events, eventVariationMap: map, noTickets: new Set(events.map((ev) => ev.id).filter((id) => !mapped.has(id))) };
}

export async function orderToEventSeats(order, eventVariationMap, env, deps = {}, caches = {}) {
  const byEvent = new Map();
  if (!isPaidTicketOrder(order, eventVariationMap)) return byEvent;

  const returned = new Map();
  for (const r of order.returns || []) {
    for (const rl of r.return_line_items || []) {
      returned.set(rl.source_line_item_uid, (returned.get(rl.source_line_item_uid) || 0) + Number(rl.quantity || 0));
    }
  }

  const customers = caches.customers || new Map();
  const payments = caches.payments || new Map();

  async function getCustomer(id) {
    if (!id) return {};
    if (!customers.has(id)) {
      const res = await squareFetch(env, `/customers/${encodeURIComponent(id)}`, null, deps).catch(() => ({}));
      customers.set(id, res.customer || {});
    }
    return customers.get(id);
  }

  async function getPayment(o) {
    if (!payments.has(o.id)) {
      let p = {};
      for (const t of o.tenders || []) {
        if (!t.payment_id) continue;
        const res = await squareFetch(env, `/payments/${encodeURIComponent(t.payment_id)}`, null, deps).catch(() => ({}));
        p = res.payment || {};
        if (p.buyer_email_address) break;
      }
      payments.set(o.id, p);
    }
    return payments.get(o.id);
  }

  const ful = (order.fulfillments || [])[0] || {};
  const rec = (ful.pickup_details || ful.shipment_details || ful.delivery_details || ful.digital_details || {}).recipient || {};
  const customer = (!rec.email_address && order.customer_id) ? await getCustomer(order.customer_id) : {};
  const buyer = rec.display_name || [customer.given_name, customer.family_name].filter(Boolean).join(' ');

  for (const li of order.line_items || []) {
    const evId = getVariationEvent(eventVariationMap, li.catalog_object_id);
    if (!evId) continue;
    const qty = Number(li.quantity || 1) - (returned.get(li.uid) || 0);
    if (qty <= 0) continue;

    const f = extractLineFields(li);
    let em = pickEmail(f, rec, customer);
    if (!em.email) em = pickEmail(f, rec, customer, await getPayment(order));

    const attendeeName = pickField(f, /attendee name/i);
    const seats = splitSeats({
      id: `${String(order.id).slice(-8)}-${String(li.uid || '0000').slice(-4)}`,
      name: attendeeName || buyer || '(no name)',
      extra: pickField(f, /additional/i),
      qty,
      type: li.variation_name || '',
      dietary: pickField(f, /diet/i),
      other: f
        .filter(([l]) => !/attendee name|additional|diet|e-?mail/i.test(l))
        .map(([l, v]) => (l ? `${l}: ` : '') + v)
        .join('; '),
      buyer: buyer && buyer !== attendeeName ? buyer : '',
      email: em.email,
      phone: rec.phone_number || customer.phone_number || '',
      created: order.created_at || '',
      paid: (order.tenders || []).map((t) => t.created_at).filter(Boolean).sort()[0] || '',
      state: order.state,
    });

    if (!byEvent.has(evId)) byEvent.set(evId, []);
    byEvent.get(evId).push(...seats);
  }

  return byEvent;
}

function extractWebhookMeta(payload) {
  const type = String(payload?.type || '');
  const objWrapper = payload?.data?.object || {};
  const inner = objWrapper.order_created
    || objWrapper.order_updated
    || objWrapper.order_fulfillment_updated
    || objWrapper.order
    || objWrapper.invoice
    || objWrapper.payment
    || objWrapper.refund
    || objWrapper;

  let resourceType = 'order';
  if (type.startsWith('invoice.')) resourceType = 'invoice';
  else if (type.startsWith('payment.')) resourceType = 'payment';
  else if (type.startsWith('refund.')) resourceType = 'refund';
  else if (type.startsWith('order.')) resourceType = 'order';
  else if (objWrapper.invoice) resourceType = 'invoice';
  else if (objWrapper.payment) resourceType = 'payment';
  else if (objWrapper.refund) resourceType = 'refund';

  const resourceId = resourceType === 'order'
    ? (inner?.order_id || inner?.id || payload?.data?.id || '')
    : (inner?.id || payload?.data?.id || '');
  const orderId = resourceType === 'order'
    ? resourceId
    : (inner?.order_id || '');
  const version = typeof inner?.version === 'number' ? inner.version : null;
  const updatedAt = inner?.updated_at || payload?.created_at || '';

  return { type, resourceType, resourceId, orderId, version, updatedAt, inner };
}

function isStaleUpdate(incoming, stored) {
  if (!stored) return false;
  if (incoming.version !== null && typeof stored.version === 'number') {
    if (incoming.version < stored.version) return true;
    if (incoming.version === stored.version && incoming.updatedAt && stored.updatedAt) {
      return incoming.updatedAt <= stored.updatedAt;
    }
    return false;
  }
  if (incoming.updatedAt && stored.updatedAt) {
    return incoming.updatedAt <= stored.updatedAt;
  }
  return false;
}

function extractSponsorIdFromInvoice(invoice) {
  if (!invoice) return '';
  if (invoice.metadata?.apwa_sponsor_id) return String(invoice.metadata.apwa_sponsor_id).trim();
  for (const cf of invoice.custom_fields || []) {
    if (/sponsor/i.test(String(cf.label || '')) && cf.value) {
      return String(cf.value).trim();
    }
  }
  return '';
}

function extractInvoicePaidAmount(invoice) {
  const reqs = invoice?.payment_requests || [];
  let cents = 0;
  for (const pr of reqs) {
    const amt = pr?.total_completed_amount_money?.amount ?? pr?.computed_amount_money?.amount;
    if (typeof amt === 'number') cents += amt;
  }
  return cents > 0 ? Number((cents / 100).toFixed(2)) : undefined;
}

/** callRosterLock answers { ok: false } instead of throwing; here that must count as a failure, so the change is tried again. */
async function saveOrThrow(env, op, payload, deps) {
  const res = await callRosterLock(env, op, payload, deps);
  if (res?.ok === false) {
    const err = new Error(`${op} not saved: ${res.error || 'unknown error'}`);
    err.code = res.error;
    throw err;
  }
  return res;
}

export async function processSquareEvent(payload, env, deps = {}) {
  const meta = extractWebhookMeta(payload);
  const dirtyKey = meta.resourceId ? `sq:dirty:${meta.resourceType}:${meta.resourceId}` : '';

  try {
    if (meta.type === 'invoice.payment_made' || (meta.type.startsWith('invoice.') && meta.inner?.status === 'PAID')) {
      const invoiceId = meta.inner?.id || meta.resourceId;
      let invoice = meta.inner?.payment_requests ? meta.inner : null;
      if (!invoice && invoiceId && env?.SQUARE_TOKEN) {
        invoice = (await squareFetch(env, `/invoices/${encodeURIComponent(invoiceId)}`, null, deps)).invoice;
      }
      const sponsorId = extractSponsorIdFromInvoice(invoice);
      const amount = extractInvoicePaidAmount(invoice);
      const paidDate = new Date().toISOString().slice(0, 10);
      await saveOrThrow(env, 'sponsor-status', {
        sponsorId: sponsorId || invoiceId,
        invoiceId,
        status: 'Paid',
        amount,
        noteAppend: `Square Invoice paid ${paidDate}`,
      }, deps).catch((err) => {
        if (err.code !== 'missing') throw err;   // an invoice for something else, or a sponsor since deleted
      });
    } else if (
      meta.type.startsWith('order.')
      || meta.type.startsWith('refund.')
      || meta.type.startsWith('payment.')
    ) {
      let orderId = meta.orderId;
      if (!orderId && meta.type.startsWith('payment.')) {
        const paymentId = meta.inner?.id || meta.resourceId;
        if (paymentId) {
          const pay = (await squareFetch(env, `/payments/${encodeURIComponent(paymentId)}`, null, deps)).payment;
          orderId = pay?.order_id || '';
        }
      }
      if (!orderId && meta.type.startsWith('refund.') && meta.inner?.payment_id) {
        const pay = (await squareFetch(env, `/payments/${encodeURIComponent(meta.inner.payment_id)}`, null, deps)).payment;
        orderId = pay?.order_id || '';
      }
      if (!orderId) return { ok: true, skipped: 'no-order-id' };

      const orderRes = await squareFetch(env, `/orders/${encodeURIComponent(orderId)}`, null, deps);
      const order = orderRes.order;
      if (!order) return { ok: true, skipped: 'missing-order' };

      const { events, eventVariationMap, noTickets } = await resolveEventsAndVariations(env, deps);
      const seatsByEvent = await orderToEventSeats(order, eventVariationMap, env, deps);
      const orderPrefix = `${String(order.id).slice(-8)}-`;

      // Update affected events (including removing rows if an order was canceled/fully returned).
      const touchedEvents = [];
      for (const ev of events) {
        if (noTickets.has(ev.id)) continue;
        const newOrderRows = seatsByEvent.get(ev.id) || [];
        const cachedRoster = env?.APWA_KV
          ? await env.APWA_KV.get(`roster:${ev.id}`, 'json').catch(() => null)
          : null;
        const existingRows = Array.isArray(cachedRoster?.rows) ? cachedRoster.rows : [];
        const hadOrder = existingRows.some((r) => String(r.id || '').startsWith(orderPrefix));

        if (newOrderRows.length > 0 || hadOrder || !cachedRoster) {
          if (env?.APWA_KV && cachedRoster) {
            const mergedRows = existingRows
              .filter((r) => !String(r.id || '').startsWith(orderPrefix))
              .concat(newOrderRows);
            await env.APWA_KV.put(`roster:${ev.id}`, JSON.stringify({
              ...cachedRoster,
              updated: new Date().toISOString(),
              rows: mergedRows,
            }));
          }
          if (newOrderRows.length > 0 || hadOrder) {
            touchedEvents.push({ ...ev, rows: newOrderRows });
          }
        }
      }

      if (touchedEvents.length > 0) {
        await saveOrThrow(env, 'roster-upsert', { events: touchedEvents, orderPrefix }, deps);
      }
    }

    if (dirtyKey && env?.APWA_KV) {
      await env.APWA_KV.delete(dirtyKey);
    }
    return { ok: true };
  } catch (err) {
    if (dirtyKey && env?.APWA_KV) {
      await env.APWA_KV.put(dirtyKey, JSON.stringify({
        payload,
        error: err?.message || 'processing error',
        failedAt: new Date().toISOString(),
      }), { expirationTtl: 604800 });
    }
    throw err;
  }
}

/**
 * Square webhook HTTP receiver:
 * - Verifies HMAC-SHA256 signature (401 on invalid)
 * - Deduplicates `event_id` in KV
 * - Rejects stale/out-of-order `version` / `updated_at`
 * - Responds 200 immediately and processes via `ctx.waitUntil()`
 */
export async function handleSquareWebhook(request, env, ctx, deps = {}) {
  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
  }

  const rawBody = await request.text();
  const sigHeader = request.headers.get('x-square-hmacsha256-signature');
  const webhookUrl = deps.webhookUrl || env?.SQUARE_WEBHOOK_URL || request.url;
  const sigOk = await verifySquareSignature(
    rawBody,
    sigHeader,
    webhookUrl,
    env?.SQUARE_WEBHOOK_SIGNATURE_KEY,
  );
  if (!sigOk) {
    return jsonResponse({ ok: false, error: 'Invalid Square webhook signature' }, 401);
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON payload' }, 400);
  }

  const eventId = String(payload?.event_id || '').trim();
  if (!eventId) {
    return jsonResponse({ ok: false, error: 'Missing event_id' }, 400);
  }

  if (env?.APWA_KV) {
    const dedupKey = `sq:evt:${eventId}`;
    const seen = await env.APWA_KV.get(dedupKey);
    if (seen) {
      return jsonResponse({ ok: true, duplicate: true, eventId }, 200);
    }
    await env.APWA_KV.put(dedupKey, payload.type || '1', { expirationTtl: 604800 });
  }

  const meta = extractWebhookMeta(payload);
  if (env?.APWA_KV && meta.resourceId) {
    const verKey = `sq:ver:${meta.resourceType}:${meta.resourceId}`;
    const storedVer = await env.APWA_KV.get(verKey, 'json').catch(() => null);
    if (isStaleUpdate(meta, storedVer)) {
      return jsonResponse({
        ok: true,
        stale: true,
        eventId,
        resourceType: meta.resourceType,
        resourceId: meta.resourceId,
        objectId: meta.resourceId,
      }, 200);
    }
    await env.APWA_KV.put(verKey, JSON.stringify({
      version: meta.version,
      updatedAt: meta.updatedAt,
      eventId,
    }), { expirationTtl: 2592000 });

    await env.APWA_KV.put(`sq:dirty:${meta.resourceType}:${meta.resourceId}`, JSON.stringify({
      payload,
      queuedAt: new Date().toISOString(),
    }), { expirationTtl: 604800 });
  }

  const work = processSquareEvent(payload, env, deps).catch((err) => {
    console.error('Square webhook async processing failed:', err?.message || err);
  });
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(work);
  } else {
    await work;
  }

  return jsonResponse({ ok: true, accepted: true, eventId, type: meta.type }, 200);
}

/**
 * Periodic reconciliation: pulls paid orders for upcoming events, excludes OPEN unpaid carts
 * and invoice-backed orders, heals missed/partial webhook writes, and replays dirty invoice updates.
 */
export async function reconcileSquare(env, deps = {}) {
  const { events, eventVariationMap, noTickets } = await resolveEventsAndVariations(env, deps);
  const locationsRes = await squareFetch(env, '/locations', null, deps);
  const locationIds = (locationsRes.locations || []).map((l) => l.id).filter(Boolean);
  if (!locationIds.length) {
    throw new Error('No Square locations found during reconciliation');
  }

  const since = new Date(Date.now() - 200 * 86400e3).toISOString();
  const orders = [];
  for (let i = 0; i < locationIds.length; i += 10) {
    let cursor;
    do {
      const res = await squareFetch(env, '/orders/search', {
        location_ids: locationIds.slice(i, i + 10),
        cursor,
        limit: 500,
        query: {
          filter: {
            state_filter: { states: ['OPEN', 'COMPLETED'] },
            date_time_filter: { created_at: { start_at: since } },
          },
          sort: { sort_field: 'CREATED_AT', sort_order: 'ASC' },
        },
      }, deps);
      orders.push(...(res.orders || []));
      cursor = res.cursor;
    } while (cursor);
  }

  const rowsByEvent = new Map(events.map((e) => [e.id, []]));
  const caches = { customers: new Map(), payments: new Map() };
  let admittedOrders = 0;
  let excludedOrders = 0;

  for (const order of orders) {
    if (!isPaidTicketOrder(order, eventVariationMap)) {
      excludedOrders++;
      continue;
    }
    admittedOrders++;
    const seatsMap = await orderToEventSeats(order, eventVariationMap, env, deps, caches);
    for (const [evId, seats] of seatsMap.entries()) {
      if (rowsByEvent.has(evId)) {
        rowsByEvent.get(evId).push(...seats);
      }
    }
  }

  const eventPayloads = events.filter((ev) => !noTickets.has(ev.id)).map((ev) => ({
    ...ev,
    rows: rowsByEvent.get(ev.id) || [],
  }));

  if (eventPayloads.length > 0) {
    await saveOrThrow(env, 'roster-upsert', { events: eventPayloads }, deps);
  }

  // Heal any dirty records recorded from partial webhook failures.
  let healedDirty = 0;
  if (env?.APWA_KV && typeof env.APWA_KV.list === 'function') {
    const listed = await env.APWA_KV.list({ prefix: 'sq:dirty:' });
    for (const key of listed.keys || []) {
      if (key.name.startsWith('sq:dirty:invoice:')) {
        const rec = await env.APWA_KV.get(key.name, 'json').catch(() => null);
        if (rec?.payload) {
          await processSquareEvent(rec.payload, env, deps).then(
            () => { healedDirty++; },
            (err) => console.error(`${key.name} still not saved:`, err?.message || err),   // kept for the next hour
          );
        }
      } else {
        await env.APWA_KV.delete(key.name);
        healedDirty++;
      }
    }
  }

  const summary = {
    ok: true,
    events: eventPayloads.length,
    ordersScanned: orders.length,
    admittedOrders,
    excludedOrders,
    healedDirty,
    at: new Date().toISOString(),
  };

  if (env?.APWA_KV) {
    await env.APWA_KV.put('reconcile:last', JSON.stringify(summary));
  }

  return summary;
}
