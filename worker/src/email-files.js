// Files attached to a message on the board's Email tab. They pass through to Gmail; the board does not keep them.
const TYPES = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', csv: 'text/csv', txt: 'text/plain',
};
const MAX_FILES = 10;
const MAX_BYTES = 10 * 1024 * 1024;

/** Checks the files from the browser; an Error's message is shown to the officer. */
export function emailFiles(raw) {
  if (raw == null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_FILES) throw new Error(`Attach at most ${MAX_FILES} files.`);
  let bytes = 0;
  const used = new Set();
  return raw.map((f) => {
    const given = String(f?.name || '').slice(0, 200), data = String(f?.data || '');
    const m = /^(.*)\.([A-Za-z]+)$/.exec(given), ext = m ? m[2].toLowerCase() : '';
    if (!Object.hasOwn(TYPES, ext)) throw new Error(`${given || 'A file'} cannot be attached. Use PDF, Word, Excel, PowerPoint, picture, CSV or text files.`);
    bytes += data.length * 0.75;
    if (bytes > MAX_BYTES + 100) throw new Error('The attachments are over 10 MB together.');
    if (!data || data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error(`${given} is empty or could not be read.`);
    const base = m[1].replace(/[^A-Za-z0-9 _&()-]+/g, ' ').replace(/ +/g, ' ').trim().slice(0, 80) || 'File';
    let filename = `${base}.${ext}`;
    for (let n = 2; used.has(filename.toLowerCase()); n++) filename = `${base} (${n}).${ext}`;
    used.add(filename.toLowerCase());
    return { filename, type: TYPES[ext], data };
  });
}
