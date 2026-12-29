// The board page's source, put together from build/board/: page.html holds the head and styles, and each "//@@ name.js"
// line in it is replaced by that file. All of it is one script on the page, so the files share their names.
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.join(import.meta.dirname, 'board');
const read = f => fs.readFileSync(path.join(DIR, f), 'utf8');
export const boardSource = () => read('page.html').replace(/^\/\/@@ ([a-z-]+\.js)\n/gm, (_, f) => read(f));
