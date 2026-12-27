// Pulls the PDH certificate details out of a Square Online event description:
//   "Topic: ..."                          -> topic
//   "Speaker: ..." / "Speakers: ..."      -> speaker (wins over About:)
//   "About: Name, PE - JOB TITLE"         -> speaker "Name, PE" (several About: lines are joined with "and")
//   "PDH: 1.5" / "1.5 PDH"                -> pdh hours (null when not stated; the Sheet then uses its default)
// "TBD" / "TBA" count as blank.

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
// Numeric entities: decimal &#39; or hex &#x27;; anything malformed or out of range is left as written.
const cp = (n, m) => (n <= 0x10ffff ? String.fromCodePoint(n) : m);
const decode = s => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (m, d, h, e) =>
  d ? cp(parseInt(d, 10), m) : h ? cp(parseInt(h, 16), m) : ENT[e.toLowerCase()] ?? m);
const lines = html => decode(String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, ''))
  .split('\n').map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
const blank = s => (/^(tbd|tba|n\/?a)\.?$/i.test(s) ? '' : s);

export function parseDetails(html) {
  let topic = '', speaker = '', pdh = null;
  const about = [];
  for (const l of lines(html)) {
    let m;
    if (!topic && (m = /^(?:topic|presentation|title)\s*:\s*(.+)$/i.exec(l))) topic = blank(m[1].trim());
    else if (!speaker && (m = /^speakers?\s*:\s*(.+)$/i.exec(l))) speaker = blank(m[1].trim());
    else if ((m = /^about\s*:\s*(.+)$/i.exec(l))) {
      const name = blank(m[1].split(/\s+[-–—]\s+/)[0].trim());
      if (name && name.length <= 80) about.push(name);
    }
    if (pdh == null && (m = /\bPDHs?\s*:?\s*(\d+(?:\.\d+)?)\b/i.exec(l) || /\b(\d+(?:\.\d+)?)\s*PDHs?\b/i.exec(l))) pdh = Number(m[1]);
  }
  if (!speaker) speaker = about.join(' and ');
  return { topic, speaker, pdh };
}

// The talk's description and the speakers' bios, for the newsletter: the lines under "Topic:" and under each "About:" or "Speaker:".
//   { abstract: [paragraph], bios: [{ name, role, text: [paragraph] }] }; a speaker with no bio is left out.
const LOGISTICS = /^(?:PDHs?\b|check[ -]?in\b|the presentation starts|charity\s*:|(?:non-?)?members?\b[^.]*\$|cost\b|register\b)/i;
export function parseStory(html) {
  const abstract = [], bios = [];
  let into = null, bio = null;
  for (const l of lines(html)) {
    let m;
    if (/^(?:topic|presentation|title)\s*:/i.test(l)) { into = abstract; bio = null; }
    else if ((m = /^(?:about|speakers?)\s*:\s*(.*)$/i.exec(l))) {
      const [name, ...role] = blank(m[1].trim()).split(/\s+[-–—]\s+/);
      bio = { name: '', role: '', text: [] };
      if (m[1].length > 200) bio.text.push(m[1].trim());   // the bio itself, with no name before it
      else Object.assign(bio, { name, role: role.join(' - ') });
      bios.push(bio);
      into = bio.text;
    } else if (LOGISTICS.test(l)) into = bio = null;
    else if (bio && !bio.text.length && l.length <= 200 && l === l.toUpperCase()) bio.role = [bio.role, l].filter(Boolean).join(', ');   // the employer, in capitals
    else if (into) into.push(l);
  }
  return { abstract, bios: bios.filter(b => b.text.length) };
}
