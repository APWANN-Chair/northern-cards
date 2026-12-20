export const DEFAULT_SHEET_IDS = {
  checkin: '1qJgdiyGR8y0LRa0UboV7UNMiLTg_xjlleGPmR8AGEtY',
  members: '1Ha6D1zCwZEp1rypwvt-6jpFk8ejrT2jIsUtbneHSN6c',
  sponsors: '1F3WGE0UQ42WZNVtGKo1Q8JcibOosK-8LZQeV1667zzA',
};

export function sheetIds(env = {}) {
  return {
    checkin: env.CHECKIN_SHEET_ID || DEFAULT_SHEET_IDS.checkin,
    members: env.MEMBERS_SHEET_ID || DEFAULT_SHEET_IDS.members,
    sponsors: env.SPONSORS_SHEET_ID || DEFAULT_SHEET_IDS.sponsors,
  };
}

export const SHEET_CHECKINS = 'Check-ins';
export const SHEET_ROSTER = 'Attendees';
export const SHEET_HEADCOUNT = 'Headcount';
export const SHEET_FEEDBACK = 'Feedback';
export const SHEET_MEMBERS = 'Members';
export const SHEET_SIGNUPS = 'Sign-ups';
export const SHEET_BOUNCED = 'Bounced';
export const SHEET_SPONSORS = 'Sponsors';

export const CK_HEAD = ['Event ID', 'Event', 'Attendee ID', 'Name', 'Checked in', 'By', 'At', 'Updated'];
export const RO_HEAD = [
  'Reg #', 'Event', 'Date', 'Attendee', 'Additional attendees', 'Seats',
  'Ticket', 'Dietary', 'Bought by', 'Email', 'Phone', 'Registered',
  'Checked in', 'By', 'At', 'Attendee ID', 'Event ID',
];
export const HC_HEAD = [
  'Event ID', 'Event Name', 'Event Date', 'Headcount Due At',
  'Revision', 'Adjustments JSON', 'Notes', 'Sent At', 'Sent By',
];
export const FB_HEAD = ['Received', 'Event ID', 'Luncheon', 'Overall', 'Speaker/topic', 'Comment', 'Topics wanted', 'Name', 'Email'];
export const MB_HEAD = ['Name', 'E-mail Address'];
export const BOUNCED_HEAD = ['Email', 'Name', 'Reason', 'Type', 'Date'];
export const SU_HEAD = ['Email', 'Name', 'Organization', 'Request', 'Status', 'Requested', 'Done', 'Token'];
export const SP_HEAD = [
  'Received', 'Company', 'Contact', 'Email', 'Phone', 'Luncheon',
  'Event ID', 'Status', 'Amount', 'Logo', 'Notes', 'Thanked', 'Sponsor ID',
];

export const SP_STATUSES = ['Inquiry', 'Confirmed', 'Paid', 'Thanked', 'Declined'];

export function colIndexMap(head) {
  const map = {};
  head.forEach((name, idx) => { map[name] = idx; });
  return map;
}

export const HC_C = colIndexMap(HC_HEAD);
export const SP_C = colIndexMap(SP_HEAD);
export const SU_C = colIndexMap(SU_HEAD);

export function sponsorRowKey(row) {
  const rawAt = row[SP_C.Received];
  let atKey = '';
  if (rawAt instanceof Date) {
    atKey = Number.isFinite(rawAt.getTime()) ? String(rawAt.getTime()) : '';
  } else if (typeof rawAt === 'number') {
    atKey = Number.isFinite(rawAt) ? String(rawAt) : '';
  } else if (rawAt !== null && rawAt !== undefined) {
    const s = String(rawAt).trim();
    if (s) {
      if (/^-?\d+$/.test(s)) {
        atKey = s;
      } else {
        const ms = Date.parse(s);
        atKey = Number.isFinite(ms) ? String(ms) : s;
      }
    }
  }
  return `${atKey}|${String(row[SP_C.Email] || '').trim().toLowerCase()}|${String(row[SP_C['Event ID']] || '').trim()}`;
}
