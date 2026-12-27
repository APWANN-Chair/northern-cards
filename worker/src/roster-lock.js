import {
  APPROVED_TOPICS_HEAD,
  BOUNCED_HEAD,
  CK_HEAD,
  FY_SUMMARY_HEAD,
  HC_C,
  HC_HEAD,
  MB_HEAD,
  RO_HEAD,
  SHEET_APPROVED_TOPICS,
  SHEET_BOUNCED,
  SHEET_CHECKINS,
  SHEET_FY_SUMMARY,
  SHEET_HEADCOUNT,
  SHEET_MEMBERS,
  SHEET_ROSTER,
  SHEET_SIGNUPS,
  SHEET_SPEAKERS,
  SHEET_SPONSORS,
  SP_C,
  SP_HEAD,
  SP_STATUSES,
  SPK_C,
  SPK_HEAD,
  SPK_STATUSES,
  SU_C,
  SU_HEAD,
  sheetIds,
  sponsorRowKey,
} from './constants.js';
import { convertInvoicePdf, invoiceNumber } from './invoice.js';
import * as defaultSheets from './sheets.js';
import { cleanText, jsonResponse, normalizeEmail, sheetText } from './utils.js';

const LINK_TTL_MS = 7 * 86400 * 1000;

function padRow(row, width) {
  const out = (row || []).slice(0, width);
  while (out.length < width) out.push('');
  return out;
}

function parseBool(v) {
  return v === true || String(v).trim().toLowerCase() === 'true' || String(v).trim().toLowerCase() === 'yes';
}

function normalizeYesNo(v) {
  return v === true || /^(true|yes|1)$/i.test(String(v ?? '').trim()) ? 'Yes' : 'No';
}

function parseChecksMap(rows, eventId) {
  const out = {};
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (String(r[0] || '') !== String(eventId)) continue;
    out[String(r[2] || '')] = {
      in: parseBool(r[4]),
      by: String(r[5] || '').replace(/^'/, ''),
      at: String(r[6] || ''),
    };
  }
  return out;
}

/**
 * Durable Object that serializes concurrent Google Sheets writes (`roster-upsert`,
 * `checkin-set`, `sponsor-status`) through a strict in-DO promise queue.
 */
export class RosterLock {
  constructor(state, env, deps = {}) {
    this.state = state;
    this.env = env;
    this.deps = deps;
    this.queue = Promise.resolve();
  }

  enqueue(fn) {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => {});
    return next;
  }

  async fetch(request) {
    if (request.method !== 'POST') {
      return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
    }
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ ok: false, error: 'Invalid JSON body' }, 400);
    }

    const url = new URL(request.url);
    const pathOp = url.pathname.replace(/^\/+/, '');
    const op = body.op || pathOp;

    try {
      const result = await this.enqueue(() => this.dispatch(op, body));
      const status = result.ok === false && result.status ? result.status : 200;
      return jsonResponse(result, status);
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || 'RosterLock error' }, 500);
    }
  }

  async dispatch(op, payload) {
    const sheets = this.deps.sheets || defaultSheets;
    const opts = { fetchImpl: this.deps.fetchImpl };

    if (op === 'roster-upsert') {
      return this.handleRosterUpsert(payload, sheets, opts);
    }
    if (op === 'checkin-set') {
      return this.handleCheckinSet(payload, sheets, opts);
    }
    if (op === 'invoice-number') {
      return { ok: true, number: await invoiceNumber(this.env, payload.notes, payload.nowMs) };
    }
    if (op === 'invoice-pdf') {
      return convertInvoicePdf(payload, this.env, this.deps);
    }
    if (op === 'sponsor-delete') {
      return this.handleSponsorDelete(payload, sheets, opts);
    }
    if (op === 'sponsor-status') {
      return this.handleSponsorStatus(payload, sheets, opts);
    }
    if (op === 'headcount-save') {
      return this.handleHeadcountSave(payload, sheets, opts);
    }
    if (op === 'headcount-sent') {
      return this.handleHeadcountSent(payload, sheets, opts);
    }
    if (op === 'member-unsubscribe') {
      return this.handleMemberUnsubscribe(payload, sheets, opts);
    }
    if (op === 'member-bounce') {
      return this.handleMemberBounce(payload, sheets, opts);
    }
    if (op === 'member-confirm') {
      return this.handleMemberConfirm(payload, sheets, opts);
    }
    if (op === 'speaker-submit') {
      return this.handleSpeakerSubmit(payload, sheets, opts);
    }
    if (op === 'speaker-status') {
      return this.handleSpeakerStatus(payload, sheets, opts);
    }
    if (op === 'speaker-topics') {
      return this.handleSpeakerTopics(payload, sheets, opts);
    }
    if (op === 'fy-summary-write') {
      return this.handleFySummaryWrite(payload, sheets, opts);
    }
    return { ok: false, status: 400, error: `Unknown RosterLock op: ${op}` };
  }

  async ensureTab(sheets, spreadsheetId, sheetName, headerRow) {
    if (typeof sheets.ensureSheetExists === 'function') {
      return sheets.ensureSheetExists(spreadsheetId, sheetName, headerRow, this.env, { ...this.deps, sheets });
    }
    if (typeof sheets.getSpreadsheetMeta === 'function') {
      return defaultSheets.ensureSheetExists(spreadsheetId, sheetName, headerRow, this.env, { ...this.deps, sheets });
    }
    return { ok: true, created: false };
  }

  /** Replaces one fiscal year's rows on the FY Summary tab; other years are kept as they are. */
  async handleFySummaryWrite(payload, sheets, opts) {
    const fy = String(payload.fy || '');
    if (!/^\d{4}-\d{4}$/.test(fy) || !Array.isArray(payload.rows)) {
      return { ok: false, status: 400, error: 'Invalid FY Summary payload' };
    }
    const ids = sheetIds(this.env);
    await this.ensureTab(sheets, ids.checkin, SHEET_FY_SUMMARY, FY_SUMMARY_HEAD);
    // No catch here: writing after a failed read would erase the other fiscal years.
    const existing = await sheets.getValues(this.env, ids.checkin, `${SHEET_FY_SUMMARY}!A:R`, opts);
    const isNumeric = (v) => typeof v === 'string' && /^-?[\d,]+(\.\d+)?$/.test(v);
    const kept = existing
      .filter((r) => /^\d{4}-\d{4}$/.test(String(r[0] || '')) && String(r[0]) !== fy)
      .map((r) => padRow(r, FY_SUMMARY_HEAD.length)
        .map((v, i) => (i >= 4 && i <= 16 && isNumeric(v) ? Number(v.replace(/,/g, '')) : v)));
    const rows = [...kept, ...payload.rows.map((r) => padRow(r, FY_SUMMARY_HEAD.length))]
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    await sheets.batchClearAndWrite(
      this.env,
      ids.checkin,
      `${SHEET_FY_SUMMARY}!A:R`,
      `${SHEET_FY_SUMMARY}!A1`,
      [FY_SUMMARY_HEAD, ...rows],
      opts,
    );
    return { ok: true, fy, rowsWritten: payload.rows.length };
  }

  async handleRosterUpsert(payload, sheets, opts) {
    const ids = sheetIds(this.env);
    const events = Array.isArray(payload.events) ? payload.events : [];
    const orderPrefix = payload.orderPrefix ? String(payload.orderPrefix) : '';
    const listedIds = new Set(events.map((e) => String(e.id)));

    const [existingRoster, existingChecks] = await Promise.all([
      sheets.getValues(this.env, ids.checkin, `${SHEET_ROSTER}!A:Q`, opts).catch(() => []),
      sheets.getValues(this.env, ids.checkin, `${SHEET_CHECKINS}!A:H`, opts).catch(() => []),
    ]);

    const checksByEvent = new Map();
    for (const ev of events) {
      checksByEvent.set(String(ev.id), parseChecksMap(existingChecks, ev.id));
    }

    const startIdx = existingRoster.length && String(existingRoster[0][0] || '').trim() === 'Reg #' ? 1 : 0;
    const dataRows = existingRoster.slice(startIdx);
    const keptRows = dataRows
      .filter((r) => {
        const evId = String(r[16] || '').trim();
        if (!evId) return false;
        if (!listedIds.has(evId)) return true;
        if (orderPrefix) {
          return !String(r[15] || '').startsWith(orderPrefix);
        }
        return false;
      })
      .map((r) => padRow(r, RO_HEAD.length));

    const newRows = [];
    for (const ev of events) {
      const evChecks = checksByEvent.get(String(ev.id)) || {};
      const keptForEvent = orderPrefix
        ? keptRows.filter((r) => String(r[16] || '') === String(ev.id)).length
        : 0;
      const sorted = (ev.rows || [])
        .slice()
        .sort((a, b) => String(a.created || '').localeCompare(String(b.created || '')) || String(a.id).localeCompare(String(b.id)));
      sorted.forEach((r, idx) => {
        const ck = evChecks[r.id] || {};
        newRows.push([
          keptForEvent + idx + 1,
          ev.name || '',
          ev.when || '',
          r.name || '',
          r.extra || '',
          r.qty ?? 1,
          r.type || '',
          r.dietary || '',
          r.buyer || '',
          r.email || '',
          r.phone || '',
          r.created || '',
          ck.in ? 'Yes' : '',
          ck.in ? ck.by : '',
          ck.in && ck.at ? ck.at : '',
          r.id || '',
          ev.id || '',
        ]);
      });

      if (this.env?.APWA_KV && !orderPrefix) {
        await this.env.APWA_KV.put(
          `roster:${ev.id}`,
          JSON.stringify({
            id: ev.id,
            name: ev.name || '',
            when: ev.when || '',
            updated: new Date().toISOString(),
            rows: sorted,
          }),
        );
      }
    }

    const allRows = [RO_HEAD, ...keptRows, ...newRows];
    await sheets.batchClearAndWrite(
      this.env,
      ids.checkin,
      `${SHEET_ROSTER}!A:Q`,
      `${SHEET_ROSTER}!A1`,
      allRows,
      opts,
    );

    if (this.env?.APWA_KV && events.length > 0) {
      await this.env.APWA_KV.put(
        'roster:events',
        JSON.stringify(events.map((e) => ({ id: e.id, name: e.name, when: e.when, start: e.start, end: e.end }))),
      );
    }

    return { ok: true, eventsUpdated: events.length, rowsWritten: newRows.length };
  }

  async handleCheckinSet(payload, sheets, opts) {
    const ids = sheetIds(this.env);
    const changes = Array.isArray(payload.changes) ? payload.changes : [payload];
    const [ckRowsRaw, roRowsRaw] = await Promise.all([
      sheets.getValues(this.env, ids.checkin, `${SHEET_CHECKINS}!A:H`, opts).catch(() => []),
      sheets.getValues(this.env, ids.checkin, `${SHEET_ROSTER}!A:Q`, opts).catch(() => []),
    ]);

    const ckRows = ckRowsRaw.length ? ckRowsRaw.map((r) => padRow(r, CK_HEAD.length)) : [CK_HEAD.slice()];
    if (String(ckRows[0][0] || '').trim() !== CK_HEAD[0]) {
      ckRows.unshift(CK_HEAD.slice());
    }

    let ckDirty = false;
    const roUpdates = [];

    for (const c of changes) {
      if (!c || !c.event || !c.id) continue;
      const atDate = new Date(c.at || Date.now());
      const atIso = Number.isNaN(atDate.getTime()) ? new Date().toISOString() : atDate.toISOString();
      const atMs = Date.parse(atIso);
      const checkedIn = !!c.in;
      const by = checkedIn ? String(c.by || '') : '';
      const row = [
        String(c.event),
        String(c.eventName || ''),
        String(c.id),
        String(c.name || ''),
        checkedIn,
        by,
        checkedIn ? atIso : '',
        atIso,
      ];

      let foundIdx = -1;
      for (let i = 1; i < ckRows.length; i++) {
        if (String(ckRows[i][0]) === String(c.event) && String(ckRows[i][2]) === String(c.id)) {
          foundIdx = i;
          break;
        }
      }

      if (foundIdx >= 1) {
        const lastRaw = ckRows[foundIdx][7] || ckRows[foundIdx][6];
        const prevMs = lastRaw ? Date.parse(String(lastRaw)) : 0;
        if (Number.isFinite(prevMs) && atMs < prevMs) {
          continue; // Stale tap arrived late; newer tap wins.
        }
        ckRows[foundIdx] = row;
      } else {
        ckRows.push(row);
      }
      ckDirty = true;

      for (let i = 1; i < roRowsRaw.length; i++) {
        if (String(roRowsRaw[i][15] || '') === String(c.id) && String(roRowsRaw[i][16] || '') === String(c.event)) {
          roUpdates.push({
            rowNumber: i + 1,
            values: [checkedIn ? 'Yes' : '', checkedIn ? sheetText(by) : '', checkedIn ? atIso : ''],
          });
          break;
        }
      }
    }

    if (ckDirty) {
      await sheets.batchClearAndWrite(
        this.env,
        ids.checkin,
        `${SHEET_CHECKINS}!A:H`,
        `${SHEET_CHECKINS}!A1`,
        ckRows,
        opts,
      );
    }

    for (const u of roUpdates) {
      await sheets.updateValues(
        this.env,
        ids.checkin,
        `${SHEET_ROSTER}!M${u.rowNumber}:O${u.rowNumber}`,
        [u.values],
        opts,
      );
    }

    const targetEvent = payload.event || changes.find((c) => c?.event)?.event || '';
    const checks = targetEvent ? parseChecksMap(ckRows, targetEvent) : {};
    if (this.env?.APWA_KV && targetEvent) {
      await this.env.APWA_KV.put(`checkins:${targetEvent}`, JSON.stringify(checks));
    }

    return { ok: true, checks, now: new Date().toISOString() };
  }

  /** Removes one Inquiry or Declined row that has no Square invoice. Anything further along must be Declined first. */
  async handleSponsorDelete(payload, sheets, opts) {
    const ids = sheetIds(this.env);
    const rows = await sheets.getValues(this.env, ids.sponsors, `${SHEET_SPONSORS}!A:N`, opts);
    const key = String(payload.row || '').trim();
    const matches = rows.map((r, i) => i).filter((i) => i > 0 && key && sponsorRowKey(padRow(rows[i], SP_HEAD.length)) === key);
    if (!matches.length) return { ok: false, status: 404, error: 'missing' };
    if (matches.length > 1) return { ok: false, status: 409, error: 'duplicate' };
    const row = padRow(rows[matches[0]], SP_HEAD.length);
    const status = String(row[SP_C.Status] || '').trim();
    // A row with a Square invoice goes only when the caller has cancelled that same invoice.
    const invoiceId = String(row[SP_C['Invoice ID']] || '').trim();
    if (!['Inquiry', 'Declined'].includes(status) || invoiceId !== String(payload.cancelledInvoiceId || '')) {
      return { ok: false, status: 409, error: 'in_use' };
    }
    const meta = await sheets.getSpreadsheetMeta(this.env, ids.sponsors, opts);
    const sheetId = (meta?.sheets || []).find((s) => s?.properties?.title === SHEET_SPONSORS)?.properties?.sheetId;
    if (sheetId === undefined) return { ok: false, status: 404, error: 'missing' };
    await sheets.batchUpdateSpreadsheet(this.env, ids.sponsors, [
      { deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: matches[0], endIndex: matches[0] + 1 } } },
    ], opts);
    return { ok: true };
  }

  async handleSponsorStatus(payload, sheets, opts) {
    const ids = sheetIds(this.env);
    if (payload.status && !SP_STATUSES.includes(payload.status)) {
      return { ok: false, status: 400, error: 'status' };
    }

    const rows = await sheets.getValues(this.env, ids.sponsors, `${SHEET_SPONSORS}!A:N`, opts).catch(() => []);
    if (rows.length <= 1) {
      return { ok: false, status: 404, error: 'missing' };
    }

    const sponsorId = String(payload.sponsorId || '').trim();
    const invoiceId = String(payload.invoiceId || '').trim();
    const legacyKey = String(payload.row || '').trim();

    let matchIdx = -1;
    for (let i = 1; i < rows.length; i++) {
      const r = padRow(rows[i], SP_HEAD.length);
      const colId = String(r[SP_C['Sponsor ID']] || '').trim();
      const colInv = String(r[SP_C['Invoice ID']] || '').trim();
      if (sponsorId && colId && (colId === sponsorId || colId.split('|').includes(sponsorId))) {
        matchIdx = i;
        break;
      }
      if (invoiceId && ((colInv && colInv === invoiceId) || (colId && (colId === invoiceId || colId.split('|').includes(invoiceId))))) {
        matchIdx = i;
        break;
      }
      if (legacyKey && sponsorRowKey(r) === legacyKey) {
        matchIdx = i;
        break;
      }
    }

    if (matchIdx < 1) {
      return { ok: false, status: 404, error: 'missing' };
    }

    const target = padRow(rows[matchIdx], SP_HEAD.length);
    if (payload.status) target[SP_C.Status] = payload.status;
    if (payload.amount !== undefined && payload.amount !== null && payload.amount !== '') {
      target[SP_C.Amount] = payload.amount;
    }
    if (payload.eventId !== undefined) {
      target[SP_C['Event ID']] = payload.eventId;
      target[SP_C.Luncheon] = payload.luncheon || '';
      // The row key includes the luncheon: one inquiry for two luncheons must not end up as two rows with one key.
      const key = sponsorRowKey(target);
      if (rows.some((r, i) => i > 0 && i !== matchIdx && sponsorRowKey(padRow(r, SP_HEAD.length)) === key)) {
        return { ok: false, status: 409, error: 'duplicate' };
      }
    }
    if (payload.notes !== undefined) {
      target[SP_C.Notes] = payload.notes;
    } else if (payload.noteAppend) {
      const prev = String(target[SP_C.Notes] || '').replace(/^'/, '').trim();
      // Confirming again does not repeat a note.
      const added = payload.noteAppend.split('; ').filter((n) => !prev.includes(n));
      if (added.length) target[SP_C.Notes] = [prev, ...added].filter(Boolean).join('; ');
    }
    if (payload.thanked) target[SP_C.Thanked] = payload.thanked;
    if (payload.logo !== undefined) {
      target[SP_C.Logo] = String(payload.logo || '');
    }
    if (sponsorId && !String(target[SP_C['Sponsor ID']] || '').trim()) {
      target[SP_C['Sponsor ID']] = sponsorId;
    }
    if (invoiceId) {
      target[SP_C['Invoice ID']] = invoiceId;
    }

    const rowNumber = matchIdx + 1;
    await sheets.updateValues(
      this.env,
      ids.sponsors,
      `${SHEET_SPONSORS}!A${rowNumber}:N${rowNumber}`,
      [target],
      opts,
    );

    return {
      ok: true,
      rowNumber,
      status: target[SP_C.Status],
      amount: target[SP_C.Amount],
      key: sponsorRowKey(target),
      sponsorId: target[SP_C['Sponsor ID']],
      invoiceId: target[SP_C['Invoice ID']],
      logo: target[SP_C.Logo],
    };
  }

  async writeHeadcountRow(eventId, buildRow, expectedRevision, sheets, opts) {
    const id = String(eventId || '').trim();
    if (!id) return { ok: false, status: 400, error: 'Missing eventId' };

    const ids = sheetIds(this.env);
    await this.ensureTab(sheets, ids.checkin, SHEET_HEADCOUNT, HC_HEAD);
    const rawRows = await sheets.getValues(this.env, ids.checkin, `${SHEET_HEADCOUNT}!A:I`, opts).catch(() => []);
    const hasHeader = rawRows.length > 0 && String(rawRows[0][0] || '').trim() === HC_HEAD[0];
    const startIdx = hasHeader ? 1 : 0;

    let matchIdx = -1;
    for (let i = startIdx; i < rawRows.length; i++) {
      if (String(rawRows[i][HC_C['Event ID']] || '').trim() === id) {
        matchIdx = i;
        break;
      }
    }

    const existing = matchIdx >= 0 ? padRow(rawRows[matchIdx], HC_HEAD.length) : null;
    const currentRevision = existing ? (Number(existing[HC_C.Revision]) || 0) : 0;

    if (expectedRevision !== undefined && expectedRevision !== null) {
      const expected = Number(expectedRevision);
      if (!Number.isInteger(expected) || expected !== currentRevision) {
        return {
          ok: false,
          status: 409,
          error: 'conflict',
          currentRevision,
          expectedRevision: expected,
        };
      }
    }

    const strip = (v) => String(v ?? '').replace(/^'/, '');
    const nextRevision = currentRevision + 1;
    const newRow = buildRow(existing, nextRevision, strip);

    if (matchIdx >= 0 && hasHeader) {
      const rowNumber = matchIdx + 1;
      await sheets.updateValues(
        this.env,
        ids.checkin,
        `${SHEET_HEADCOUNT}!A${rowNumber}:I${rowNumber}`,
        [newRow],
        opts,
      );
    } else if (!hasHeader) {
      const allRows = [HC_HEAD, ...rawRows.map((r) => padRow(r, HC_HEAD.length)), newRow];
      if (matchIdx >= 0) {
        allRows.splice(1 + matchIdx, 1);
      }
      await sheets.batchClearAndWrite(
        this.env,
        ids.checkin,
        `${SHEET_HEADCOUNT}!A:I`,
        `${SHEET_HEADCOUNT}!A1`,
        allRows,
        opts,
      );
    } else {
      await sheets.appendValues(
        this.env,
        ids.checkin,
        `${SHEET_HEADCOUNT}!A:I`,
        [newRow],
        opts,
      );
    }

    if (this.env?.APWA_KV) {
      await this.env.APWA_KV.delete(`headcount:${id}`);
    }

    return { ok: true, eventId: id, revision: nextRevision, row: newRow };
  }

  async handleHeadcountSave(payload, sheets, opts) {
    const res = await this.writeHeadcountRow(
      payload.eventId,
      (existing, nextRevision, strip) => {
        const row = HC_HEAD.map(() => '');
        row[HC_C['Event ID']] = String(payload.eventId).trim();
        row[HC_C['Event Name']] = payload.eventName !== undefined
          ? String(payload.eventName || '')
          : strip(existing?.[HC_C['Event Name']]);
        row[HC_C['Event Date']] = payload.eventDate !== undefined
          ? String(payload.eventDate || '')
          : strip(existing?.[HC_C['Event Date']]);
        row[HC_C['Headcount Due At']] = payload.headcountDueAt !== undefined
          ? String(payload.headcountDueAt || '')
          : strip(existing?.[HC_C['Headcount Due At']]);
        row[HC_C.Revision] = nextRevision;
        row[HC_C['Adjustments JSON']] = payload.adjustments !== undefined
          ? JSON.stringify(Array.isArray(payload.adjustments) ? payload.adjustments : [])
          : (strip(existing?.[HC_C['Adjustments JSON']]) || '[]');
        row[HC_C.Notes] = payload.notes !== undefined
          ? String(payload.notes || '')
          : strip(existing?.[HC_C.Notes]);
        row[HC_C['Sent At']] = strip(existing?.[HC_C['Sent At']]);
        row[HC_C['Sent By']] = strip(existing?.[HC_C['Sent By']]);
        return row;
      },
      payload.expectedRevision,
      sheets,
      opts,
    );

    if (!res.ok) return res;
    return {
      ok: true,
      eventId: res.eventId,
      revision: res.revision,
      sentAt: res.row[HC_C['Sent At']] || null,
      sentBy: res.row[HC_C['Sent By']] || null,
      updatedBy: payload.officerEmail || '',
    };
  }

  async handleHeadcountSent(payload, sheets, opts) {
    const sentAt = String(payload.sentAt || new Date().toISOString());
    const sentBy = String(payload.sentBy || payload.officerEmail || '').trim();
    const res = await this.writeHeadcountRow(
      payload.eventId,
      (existing, nextRevision, strip) => {
        const row = HC_HEAD.map(() => '');
        row[HC_C['Event ID']] = String(payload.eventId).trim();
        row[HC_C['Event Name']] = payload.eventName !== undefined
          ? String(payload.eventName || '')
          : strip(existing?.[HC_C['Event Name']]);
        row[HC_C['Event Date']] = payload.eventDate !== undefined
          ? String(payload.eventDate || '')
          : strip(existing?.[HC_C['Event Date']]);
        row[HC_C['Headcount Due At']] = payload.headcountDueAt !== undefined
          ? String(payload.headcountDueAt || '')
          : strip(existing?.[HC_C['Headcount Due At']]);
        row[HC_C.Revision] = nextRevision;
        row[HC_C['Adjustments JSON']] = strip(existing?.[HC_C['Adjustments JSON']]) || '[]';
        row[HC_C.Notes] = strip(existing?.[HC_C.Notes]);
        row[HC_C['Sent At']] = sentAt;
        row[HC_C['Sent By']] = sentBy;
        return row;
      },
      payload.expectedRevision,
      sheets,
      opts,
    );

    if (!res.ok) return res;
    return {
      ok: true,
      eventId: res.eventId,
      revision: res.revision,
      sentAt,
      sentBy: sentBy || null,
    };
  }

  async handleMemberUnsubscribe(payload, sheets, opts) {
    const email = normalizeEmail(payload.email);
    if (!email) {
      return { ok: false, status: 400, error: 'Invalid email' };
    }

    const ids = sheetIds(this.env);
    const nowIso = String(payload.nowIso || new Date().toISOString());
    const [mbRows, suRows] = await Promise.all([
      sheets.getValues(this.env, ids.members, `${SHEET_MEMBERS}!A:B`, opts).catch(() => []),
      sheets.getValues(this.env, ids.members, `${SHEET_SIGNUPS}!A:H`, opts).catch(() => []),
    ]);

    let removedCount = 0;
    let removedName = '';
    const kept = [];
    if (mbRows.length > 0) {
      kept.push(mbRows[0]);
      for (let i = 1; i < mbRows.length; i++) {
        if (normalizeEmail(mbRows[i][1]) === email) {
          removedCount++;
          if (!removedName) {
            removedName = String(mbRows[i][0] || '').replace(/^'/, '').trim();
          }
        } else {
          kept.push(mbRows[i]);
        }
      }
    }

    if (removedCount > 0) {
      await sheets.batchClearAndWrite(
        this.env,
        ids.members,
        `${SHEET_MEMBERS}!A:B`,
        `${SHEET_MEMBERS}!A1`,
        kept.length ? kept : [MB_HEAD],
        opts,
      );
    }

    if (!suRows.length) {
      await sheets.updateValues(
        this.env,
        ids.members,
        `${SHEET_SIGNUPS}!A1:H1`,
        [SU_HEAD],
        opts,
      );
    }
    await sheets.appendValues(
      this.env,
      ids.members,
      `${SHEET_SIGNUPS}!A:H`,
      [[email, removedName, '', 'Leave', 'Done', nowIso, nowIso, '']],
      opts,
    );

    return { ok: true, email, removed: removedCount };
  }

  async handleMemberBounce(payload, sheets, opts) {
    const rawEntries = Array.isArray(payload.entries) ? payload.entries : [payload];
    const nowIso = new Date().toISOString();
    const seen = new Set();
    const entries = [];
    for (const item of rawEntries) {
      const email = normalizeEmail(item?.email);
      if (!email || seen.has(email)) continue;
      seen.add(email);
      entries.push({
        email,
        name: String(item?.name || '').trim(),
        reason: String(item?.reason || '').trim(),
        type: String(item?.type || 'Bounce').trim(),
        date: String(item?.date || nowIso).trim(),
      });
    }

    if (entries.length === 0) {
      return { ok: false, status: 400, error: 'No valid bounced emails' };
    }

    const ids = sheetIds(this.env);
    await this.ensureTab(sheets, ids.members, SHEET_BOUNCED, BOUNCED_HEAD);
    const [mbRows, bouncedRows] = await Promise.all([
      sheets.getValues(this.env, ids.members, `${SHEET_MEMBERS}!A:B`, opts).catch(() => []),
      sheets.getValues(this.env, ids.members, `${SHEET_BOUNCED}!A:E`, opts).catch(() => []),
    ]);

    const nameByEmail = new Map();
    let removedCount = 0;
    const kept = [];
    if (mbRows.length > 0) {
      kept.push(mbRows[0]);
      for (let i = 1; i < mbRows.length; i++) {
        const rowEmail = normalizeEmail(mbRows[i][1]);
        if (rowEmail && seen.has(rowEmail)) {
          removedCount++;
          if (!nameByEmail.has(rowEmail)) {
            nameByEmail.set(rowEmail, String(mbRows[i][0] || '').replace(/^'/, '').trim());
          }
        } else {
          kept.push(mbRows[i]);
        }
      }
    }

    if (removedCount > 0) {
      await sheets.batchClearAndWrite(
        this.env,
        ids.members,
        `${SHEET_MEMBERS}!A:B`,
        `${SHEET_MEMBERS}!A1`,
        kept.length ? kept : [MB_HEAD],
        opts,
      );
    }

    if (!bouncedRows.length) {
      await sheets.updateValues(
        this.env,
        ids.members,
        `${SHEET_BOUNCED}!A1:E1`,
        [BOUNCED_HEAD],
        opts,
      );
    }

    const rowsToAppend = entries.map((e) => [
      e.email,
      nameByEmail.get(e.email) || e.name || '',
      e.reason,
      e.type,
      e.date,
    ]);

    await sheets.appendValues(
      this.env,
      ids.members,
      `${SHEET_BOUNCED}!A:E`,
      rowsToAppend,
      opts,
    );

    return { ok: true, movedCount: removedCount, bouncedCount: rowsToAppend.length };
  }

  async handleMemberConfirm(payload, sheets, opts) {
    const token = String(payload?.token || '').trim().toLowerCase();
    const kind = String(payload?.kind || '').trim();
    const nowMs = typeof payload?.nowMs === 'number' ? payload.nowMs : Date.now();
    if (!/^[a-f0-9]{32}$/.test(token) || (kind !== 'Join' && kind !== 'Leave')) {
      return { ok: false, status: 400, error: 'link' };
    }

    const ids = sheetIds(this.env);
    const suRows = await sheets.getValues(this.env, ids.members, `${SHEET_SIGNUPS}!A:H`, opts).catch(() => []);
    let matchIdx = -1;
    for (let i = 1; i < suRows.length; i++) {
      if (String(suRows[i][SU_C.Token] || '').trim().toLowerCase() === token) {
        matchIdx = i;
        break;
      }
    }
    if (matchIdx < 1 || suRows[matchIdx][SU_C.Status] !== 'Pending' || suRows[matchIdx][SU_C.Request] !== kind) {
      return { ok: false, status: 400, error: 'link' };
    }

    const reqMs = Date.parse(String(suRows[matchIdx][SU_C.Requested] || ''));
    if (!Number.isFinite(reqMs) || nowMs - reqMs > LINK_TTL_MS) {
      await sheets.updateValues(
        this.env,
        ids.members,
        `${SHEET_SIGNUPS}!E${matchIdx + 1}`,
        [['Expired']],
        opts,
      );
      return { ok: false, status: 400, error: 'expired' };
    }

    const email = normalizeEmail(suRows[matchIdx][SU_C.Email]);
    const mbRows = await sheets.getValues(this.env, ids.members, `${SHEET_MEMBERS}!A:B`, opts).catch(() => []);
    const matches = [];
    for (let i = 1; i < mbRows.length; i++) {
      if (normalizeEmail(mbRows[i][1]) === email) matches.push(i);
    }

    if (kind === 'Join') {
      if (matches.length === 0) {
        const cleanName = cleanText(suRows[matchIdx][SU_C.Name], 100) || email;
        if (!mbRows.length) {
          await sheets.updateValues(this.env, ids.members, `${SHEET_MEMBERS}!A1:B1`, [MB_HEAD], opts);
        }
        await sheets.appendValues(this.env, ids.members, `${SHEET_MEMBERS}!A:B`, [[cleanName, email]], opts);
      }
    } else if (matches.length > 0) {
      const remaining = mbRows.filter((_, idx) => idx === 0 || !matches.includes(idx));
      if (remaining.length === 0) remaining.push(MB_HEAD);
      await sheets.batchClearAndWrite(
        this.env,
        ids.members,
        `${SHEET_MEMBERS}!A:B`,
        `${SHEET_MEMBERS}!A1`,
        remaining,
        opts,
      );
    }

    const doneIso = new Date(nowMs).toISOString();
    await sheets.updateValues(
      this.env,
      ids.members,
      `${SHEET_SIGNUPS}!E${matchIdx + 1}:H${matchIdx + 1}`,
      [['Done', suRows[matchIdx][SU_C.Requested], doneIso, '']],
      opts,
    );

    return { ok: true, status: kind === 'Join' ? 'subscribed' : 'left' };
  }

  async handleSpeakerSubmit(payload, sheets, opts) {
    const ids = sheetIds(this.env);
    if (!ids.speakers) {
      return { ok: false, status: 503, error: 'speakers_unconfigured' };
    }

    await this.ensureTab(sheets, ids.speakers, SHEET_SPEAKERS, SPK_HEAD);
    const speakerId = String(payload.speakerId || '').trim();
    if (!speakerId) {
      return { ok: false, status: 400, error: 'Missing speakerId' };
    }

    const row = SPK_HEAD.map(() => '');
    row[SPK_C['Speaker ID']] = speakerId;
    row[SPK_C.Received] = String(payload.received || new Date().toISOString());
    row[SPK_C.Name] = String(payload.name || '');
    row[SPK_C.Credentials] = String(payload.credentials || '');
    row[SPK_C.Organization] = String(payload.organization || '');
    row[SPK_C.Email] = String(payload.email || '');
    row[SPK_C.Phone] = String(payload.phone || '');
    row[SPK_C.Title] = String(payload.title || '');
    row[SPK_C.Abstract] = String(payload.abstract || '');
    row[SPK_C.Objectives] = String(payload.objectives || '');
    row[SPK_C['Preferred Months']] = String(payload.preferredMonths || '');
    row[SPK_C['AV Needs']] = String(payload.avNeeds || '');
    row[SPK_C.Status] = 'Proposed';
    row[SPK_C['Event ID']] = '';
    row[SPK_C['Event Name']] = '';
    row[SPK_C.PDH] = '';
    row[SPK_C['Headshot Key']] = String(payload.headshotKey || '');
    row[SPK_C['Headshot Approved']] = String(payload.headshotApproved || 'No');
    row[SPK_C.Notes] = String(payload.notes || '');
    row[SPK_C.Bio] = String(payload.bio || '');

    await sheets.appendValues(this.env, ids.speakers, `${SHEET_SPEAKERS}!A:U`, [row], opts);
    return { ok: true, speakerId, status: 'Proposed' };
  }

  async syncSpeakerHeadcountComp(eventId, eventName, compEntry, removeOnly, sheets, opts) {
    const id = String(eventId || '').trim();
    if (!id) return;
    const compId = compEntry.id;
    const ids = sheetIds(this.env);
    if (removeOnly) {
      const hcRows = await sheets.getValues(this.env, ids.checkin, `${SHEET_HEADCOUNT}!A:I`, opts).catch(() => []);
      const hasRow = hcRows.some((r) => String(r[HC_C['Event ID']] || '').trim() === id);
      if (!hasRow) return;
    }

    await this.writeHeadcountRow(
      id,
      (existing, nextRevision, strip) => {
        let existingAdj = [];
        try {
          const raw = strip(existing?.[HC_C['Adjustments JSON']]).trim();
          const parsed = raw ? JSON.parse(raw) : [];
          if (Array.isArray(parsed)) existingAdj = parsed;
        } catch {
          existingAdj = [];
        }
        const filtered = existingAdj.filter((a) => String(a?.id || '') !== compId);
        if (!removeOnly) {
          filtered.push(compEntry);
        }

        const row = HC_HEAD.map(() => '');
        row[HC_C['Event ID']] = id;
        row[HC_C['Event Name']] = strip(existing?.[HC_C['Event Name']]) || String(eventName || '');
        row[HC_C['Event Date']] = strip(existing?.[HC_C['Event Date']]);
        row[HC_C['Headcount Due At']] = strip(existing?.[HC_C['Headcount Due At']]);
        row[HC_C.Revision] = nextRevision;
        row[HC_C['Adjustments JSON']] = JSON.stringify(filtered);
        row[HC_C.Notes] = strip(existing?.[HC_C.Notes]);
        row[HC_C['Sent At']] = strip(existing?.[HC_C['Sent At']]);
        row[HC_C['Sent By']] = strip(existing?.[HC_C['Sent By']]);
        return row;
      },
      undefined,
      sheets,
      opts,
    );
  }

  async handleSpeakerStatus(payload, sheets, opts) {
    const ids = sheetIds(this.env);
    if (!ids.speakers) {
      return { ok: false, status: 503, error: 'speakers_unconfigured' };
    }

    const speakerId = String(payload.speakerId || '').trim();
    if (!speakerId) {
      return { ok: false, status: 400, error: 'Missing speakerId' };
    }
    if (payload.status !== undefined && payload.status !== null && !SPK_STATUSES.includes(payload.status)) {
      return { ok: false, status: 400, error: 'Invalid speaker status' };
    }

    const rows = await sheets.getValues(this.env, ids.speakers, `${SHEET_SPEAKERS}!A:U`, opts).catch(() => []);
    if (rows.length <= 1) {
      return { ok: false, status: 404, error: 'missing' };
    }

    const strip = (v) => String(v ?? '').replace(/^'/, '');
    let matchIdx = -1;
    for (let i = 1; i < rows.length; i++) {
      if (strip(rows[i][SPK_C['Speaker ID']]).trim() === speakerId) {
        matchIdx = i;
        break;
      }
    }
    if (matchIdx < 1) {
      return { ok: false, status: 404, error: 'missing' };
    }

    const target = padRow(rows[matchIdx], SPK_HEAD.length);
    const oldStatus = strip(target[SPK_C.Status]).trim();
    const oldEventId = strip(target[SPK_C['Event ID']]).trim();

    if (payload.status !== undefined && payload.status !== null) target[SPK_C.Status] = String(payload.status);
    if (payload.eventId !== undefined) {
      const nextEventId = String(payload.eventId || '');
      target[SPK_C['Event ID']] = nextEventId;
      if (payload.eventName === undefined && (!nextEventId.trim() || nextEventId.trim() !== oldEventId)) {
        target[SPK_C['Event Name']] = '';
      }
    }
    if (payload.eventName !== undefined) target[SPK_C['Event Name']] = String(payload.eventName || '');
    if (payload.pdh !== undefined) target[SPK_C.PDH] = payload.pdh === '' || payload.pdh === null ? '' : String(payload.pdh);
    if (payload.headshotApproved !== undefined) {
      target[SPK_C['Headshot Approved']] = normalizeYesNo(payload.headshotApproved);
    }
    if (payload.notes !== undefined) target[SPK_C.Notes] = String(payload.notes || '');
    if (payload.description !== undefined) target[SPK_C.Description] = String(payload.description || '');

    const rowNumber = matchIdx + 1;
    await sheets.updateValues(
      this.env,
      ids.speakers,
      `${SHEET_SPEAKERS}!A${rowNumber}:U${rowNumber}`,
      [target],
      opts,
    );

    const newStatus = strip(target[SPK_C.Status]).trim();
    const newEventId = strip(target[SPK_C['Event ID']]).trim();
    const newEventName = strip(target[SPK_C['Event Name']]).trim();
    const speakerName = strip(target[SPK_C.Name]).trim();
    const speakerEmail = normalizeEmail(strip(target[SPK_C.Email]));

    const compEntry = {
      id: `speaker:${speakerId}`,
      speakerId,
      label: `Speaker: ${speakerName || speakerId}`,
      count: 1,
      email: speakerEmail,
    };

    if (oldEventId && oldStatus === 'Scheduled' && (newStatus !== 'Scheduled' || newEventId !== oldEventId)) {
      await this.syncSpeakerHeadcountComp(oldEventId, '', compEntry, true, sheets, opts);
    }

    let headcountSynced = false;
    // A month with no Square event yet (m202703) has no headcount; moveSpeakersToEvents adds the seat later.
    if (newStatus === 'Scheduled' && newEventId && !/^m\d{6}$/.test(newEventId)) {
      await this.syncSpeakerHeadcountComp(newEventId, newEventName, compEntry, false, sheets, opts);
      headcountSynced = true;
    }

    return {
      ok: true,
      speakerId,
      status: newStatus,
      eventId: newEventId,
      eventName: newEventName,
      pdh: strip(target[SPK_C.PDH]),
      headshotApproved: strip(target[SPK_C['Headshot Approved']]),
      notes: strip(target[SPK_C.Notes]),
      headcountSynced,
    };
  }

  async handleSpeakerTopics(payload, sheets, opts) {
    const ids = sheetIds(this.env);
    if (!ids.speakers) {
      return { ok: false, status: 503, error: 'speakers_unconfigured' };
    }

    const action = String(payload.action || '').trim().toLowerCase();
    const topic = cleanText(payload.topic, 200);
    const topicPlain = String(topic || '').replace(/^'/, '').trim();
    if ((action !== 'approve' && action !== 'remove') || !topicPlain) {
      return { ok: false, status: 400, error: 'Invalid topic action' };
    }

    await this.ensureTab(sheets, ids.speakers, SHEET_APPROVED_TOPICS, APPROVED_TOPICS_HEAD);
    const rows = await sheets.getValues(this.env, ids.speakers, `${SHEET_APPROVED_TOPICS}!A:C`, opts).catch(() => []);
    const startIdx = rows.length > 0 && String(rows[0][0] || '').trim() === APPROVED_TOPICS_HEAD[0] ? 1 : 0;
    const topicKey = topicPlain.toLowerCase();

    if (action === 'approve') {
      const exists = rows.slice(startIdx).some(
        (r) => String(r[0] || '').replace(/^'/, '').trim().toLowerCase() === topicKey,
      );
      if (!exists) {
        await sheets.appendValues(
          this.env,
          ids.speakers,
          `${SHEET_APPROVED_TOPICS}!A:C`,
          [[topic, String(payload.approvedBy || ''), String(payload.approvedAt || new Date().toISOString())]],
          opts,
        );
      }
      return { ok: true, action, topic: topicPlain };
    }

    const kept = [APPROVED_TOPICS_HEAD];
    for (let i = startIdx; i < rows.length; i++) {
      const r = rows[i];
      const existingTopic = String(r[0] || '').replace(/^'/, '').trim();
      if (!existingTopic || existingTopic.toLowerCase() === topicKey) continue;
      kept.push(padRow(r, APPROVED_TOPICS_HEAD.length));
    }
    await sheets.batchClearAndWrite(
      this.env,
      ids.speakers,
      `${SHEET_APPROVED_TOPICS}!A:C`,
      `${SHEET_APPROVED_TOPICS}!A1`,
      kept,
      opts,
    );
    return { ok: true, action, topic: topicPlain };
  }
}

export async function callRosterLock(env, op, payload, deps = {}) {
  if (deps.rosterLock && typeof deps.rosterLock.dispatch === 'function' && typeof deps.rosterLock.fetch !== 'function') {
    return deps.rosterLock.dispatch(op, payload);
  }
  const target = deps.rosterLock || env.ROSTER_LOCK.get(env.ROSTER_LOCK.idFromName(deps.lockName || 'global-roster-lock'));
  const res = await target.fetch(new Request(`https://roster-lock/${op}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ op, ...payload }),
  }));
  return res.json();
}
