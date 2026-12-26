// Luncheon months for the sponsor form: every Square event still ahead, plus a placeholder for each later month
// with no event yet (skipping months without a luncheon), through the fiscal year end and always at least
// MIN_LUNCHEONS choices. This month is offered only while its Square event is ahead: once the luncheon is over it
// leaves the Square list, and a placeholder would offer it again. A placeholder id is "m" +
// year + month (m202705). When the real Square event for that month appears, it takes the month's place and the
// sponsors already signed up under the placeholder are matched to it by that id (aliasFor).
const TZ = 'America/Los_Angeles';
const MIN_LUNCHEONS = 6;
const ym = d => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit' }).formatToParts(d).map(x => [x.type, x.value])); return p.year + p.month; };
export const monthId = d => 'm' + ym(new Date(d));
export const aliasFor = events => Object.fromEntries(events.map(e => [e.id, monthId(e.start)]));

export function sponsorMonths(events, cfg = {}, now = new Date()) {
  const dark = (Array.isArray(cfg.no_luncheon_months) ? cfg.no_luncheon_months : [4, 8, 9]).map(Number);
  const fy = /^(\d{4})-(\d{2})/.exec(String(cfg.fiscal_year_end || ''));
  const last = fy ? +fy[1] * 12 + (+fy[2] - 1) : -1;
  const out = events.filter(e => Date.parse(e.end) > now.getTime()).map(e => ({ id: e.id, name: e.name, when: e.when, end: e.end }));
  const have = new Set(events.map(e => monthId(e.start)));
  const cur = ym(now);
  const next = +cur.slice(0, 4) * 12 + +cur.slice(4);   // the month after this one
  for (let k = next; k <= last || (out.length < MIN_LUNCHEONS && k < next + 24); k++) {
    const y = Math.floor(k / 12), m = k % 12 + 1, id = 'm' + y + String(m).padStart(2, '0');
    if (dark.includes(m) || have.has(id)) continue;
    const name = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(Date.UTC(y, m - 1, 1)));
    out.push({ id, name: name + ' luncheon', when: '', end: new Date(Date.UTC(y, m, 1, 8)).toISOString() });
  }
  return out.sort((a, b) => a.end.localeCompare(b.end));
}
