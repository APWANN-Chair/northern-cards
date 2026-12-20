import {
  CK_HEAD,
  HC_C,
  HC_HEAD,
  RO_HEAD,
  SHEET_CHECKINS,
  SHEET_HEADCOUNT,
  SHEET_ROSTER,
  SHEET_SPONSORS,
  SP_C,
  SP_HEAD,
  SP_STATUSES,
  sheetIds,
  sponsorRowKey,
} from './constants.js';
import * as defaultSheets from './sheets.js';
import { jsonResponse, sheetText } from './utils.js';

function padRow(row, width) {
  const out = (row || []).slice(0, width);
  while (out.length < width) out.push('');
  return out;
}

function parseBool(v) {
  return v === true || String(v).trim().toLowerCase() === 'true' || String(v).trim().toLowerCase() === 'yes';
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
    if (op === 'sponsor-status') {
      return this.handleSponsorStatus(payload, sheets, opts);
    }
    if (op === 'headcount-save') {
      return this.handleHeadcountSave(payload, sheets, opts);
    }
    if (op === 'headcount-sent') {
      return this.handleHeadcountSent(payload, sheets, opts);
    }
    return { ok: false, status: 400, error: `Unknown RosterLock op: ${op}` };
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

  async handleSponsorStatus(payload, sheets, opts) {
    const ids = sheetIds(this.env);
    if (payload.status && !SP_STATUSES.includes(payload.status)) {
      return { ok: false, status: 400, error: 'status' };
    }

    const rows = await sheets.getValues(this.env, ids.sponsors, `${SHEET_SPONSORS}!A:M`, opts).catch(() => []);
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
      if (sponsorId && colId && (colId === sponsorId || colId.split('|').includes(sponsorId))) {
        matchIdx = i;
        break;
      }
      if (invoiceId && colId && (colId === invoiceId || colId.split('|').includes(invoiceId))) {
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
    if (payload.notes !== undefined) {
      target[SP_C.Notes] = payload.notes;
    } else if (payload.noteAppend) {
      const prev = String(target[SP_C.Notes] || '').replace(/^'/, '').trim();
      target[SP_C.Notes] = prev ? `${prev}; ${payload.noteAppend}` : payload.noteAppend;
    }
    if (invoiceId && !String(target[SP_C['Sponsor ID']] || '').includes(invoiceId)) {
      const prevId = String(target[SP_C['Sponsor ID']] || '').trim();
      target[SP_C['Sponsor ID']] = prevId ? `${prevId}|${invoiceId}` : invoiceId;
    }

    const rowNumber = matchIdx + 1;
    await sheets.updateValues(
      this.env,
      ids.sponsors,
      `${SHEET_SPONSORS}!A${rowNumber}:M${rowNumber}`,
      [target],
      opts,
    );

    return { ok: true, rowNumber, status: target[SP_C.Status], sponsorId: target[SP_C['Sponsor ID']] };
  }

  async writeHeadcountRow(eventId, buildRow, expectedRevision, sheets, opts) {
    const id = String(eventId || '').trim();
    if (!id) return { ok: false, status: 400, error: 'Missing eventId' };

    const ids = sheetIds(this.env);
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
}

export async function callRosterLock(env, op, payload, deps = {}) {
  if (deps.rosterLock && typeof deps.rosterLock.dispatch === 'function' && typeof deps.rosterLock.fetch !== 'function') {
    return deps.rosterLock.dispatch(op, payload);
  }
  const target = deps.rosterLock || env.ROSTER_LOCK.get(env.ROSTER_LOCK.idFromName('global-roster-lock'));
  const res = await target.fetch(new Request(`https://roster-lock/${op}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ op, ...payload }),
  }));
  return res.json();
}
