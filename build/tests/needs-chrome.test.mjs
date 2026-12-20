import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  CARD_INPUTS,
  TENT_INPUTS,
  SOCIAL_INPUTS,
  CARD_STAMP,
  TENT_STAMP,
  SOCIAL_STAMP,
  outName,
  day,
  slug,
  pdfName,
  computeHash,
  checkChrome,
} from '../needs-chrome.mjs';

function makeFixture(t, {
  withSponsors = false,
  withTentsIndex = true,
  withPromo = true,
  officers = [{ name: 'Ada Lovelace', slug: 'ada-lovelace', vcard: 'v' }],
  events = [{
    id: 'EV1',
    name: 'APWA Northern Nevada January 2027 Luncheon',
    start: '2027-01-21T19:30:00.000Z',
  }],
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'needs-chrome-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (rel, data) => {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data);
  };

  write('build/officers.out.json', JSON.stringify(officers));
  write('events.json', JSON.stringify(events));
  for (const f of new Set([...CARD_INPUTS, ...TENT_INPUTS, ...SOCIAL_INPUTS])) {
    if (f === 'events.json') continue;
    if (f === 'sponsors.json' && !withSponsors) continue;
    write(f, 'content:' + f);
  }
  write(CARD_STAMP, computeHash(dir, CARD_INPUTS) + '\n');
  write(TENT_STAMP, computeHash(dir, TENT_INPUTS, { allowMissing: true }) + '\n');
  write(SOCIAL_STAMP, computeHash(dir, SOCIAL_INPUTS, { allowMissing: true }) + '\n');
  for (const o of officers) write(outName(o), 'png');
  for (const e of events) write('table-tents/' + pdfName(e), 'pdf');
  if (withTentsIndex) write('table-tents/index.html', '<html></html>\n');
  if (withPromo) write('promo.json', '{"updated":"2026-01-01T00:00:00.000Z","items":[]}\n');
  return dir;
}

test('needs-chrome: reports needed=false when hashes and outputs are up to date (with and without sponsors.json)', (t) => {
  const withoutSponsors = makeFixture(t, { withSponsors: false });
  assert.deepEqual(checkChrome(withoutSponsors), { needed: false, cards: false, tents: false, social: false });

  const withSponsors = makeFixture(t, { withSponsors: true });
  assert.deepEqual(checkChrome(withSponsors), { needed: false, cards: false, tents: false, social: false });
});

test('needs-chrome: reports only the missing output target as needed', (t) => {
  const dir1 = makeFixture(t);
  fs.rmSync(path.join(dir1, 'APWA_Card_Ada_Lovelace.png'));
  assert.deepEqual(checkChrome(dir1), { needed: true, cards: true, tents: false, social: false });

  const dir2 = makeFixture(t);
  fs.rmSync(path.join(dir2, 'table-tents/2027-01-21-apwa-northern-nevada-january-2027-luncheon.pdf'));
  assert.deepEqual(checkChrome(dir2), { needed: true, cards: false, tents: true, social: false });

  const dir3 = makeFixture(t, { withTentsIndex: false });
  assert.deepEqual(checkChrome(dir3), { needed: true, cards: false, tents: true, social: false });

  const dir4 = makeFixture(t, { withPromo: false });
  assert.deepEqual(checkChrome(dir4), { needed: true, cards: false, tents: false, social: true });
});

test('needs-chrome: empty events.json ([]) rebuilds tents when table-tents/index.html is missing and skips when present', (t) => {
  const missingIndex = makeFixture(t, { events: [], withTentsIndex: false });
  assert.deepEqual(checkChrome(missingIndex), { needed: true, cards: false, tents: true, social: false });

  const withIndex = makeFixture(t, { events: [], withTentsIndex: true });
  assert.deepEqual(checkChrome(withIndex), { needed: false, cards: false, tents: false, social: false });
});

test('needs-chrome: reports needed=true on hash mismatch, missing hash, or changed inputs (including build/qr.mjs)', (t) => {
  const dir1 = makeFixture(t);
  fs.writeFileSync(path.join(dir1, 'build/card-image.out.html'), 'updated html');
  assert.deepEqual(checkChrome(dir1), { needed: true, cards: true, tents: false, social: false });

  const dirQr = makeFixture(t);
  fs.writeFileSync(path.join(dirQr, 'build/qr.mjs'), 'updated qr helper');
  assert.deepEqual(checkChrome(dirQr), { needed: true, cards: true, tents: true, social: false });

  const dir2 = makeFixture(t, { withSponsors: true });
  fs.writeFileSync(path.join(dir2, 'sponsors.json'), '{"EV1":["Acme"]}');
  assert.deepEqual(checkChrome(dir2), { needed: true, cards: false, tents: true, social: true });

  const dir3 = makeFixture(t);
  fs.rmSync(path.join(dir3, CARD_STAMP));
  assert.deepEqual(checkChrome(dir3), { needed: true, cards: true, tents: false, social: false });

  const dir4 = makeFixture(t);
  fs.writeFileSync(path.join(dir4, TENT_STAMP), 'deadbeef\n');
  assert.deepEqual(checkChrome(dir4), { needed: true, cards: false, tents: true, social: false });

  const dir5 = makeFixture(t);
  fs.writeFileSync(path.join(dir5, SOCIAL_STAMP), 'deadbeef\n');
  assert.deepEqual(checkChrome(dir5), { needed: true, cards: false, tents: false, social: true });
});

test('needs-chrome: handles malformed, non-array, or invalid manifest JSON without throwing', (t) => {
  const dir1 = makeFixture(t);
  fs.writeFileSync(path.join(dir1, 'events.json'), '{bad json');
  assert.deepEqual(checkChrome(dir1), { needed: true, cards: false, tents: true, social: true });

  const dir2 = makeFixture(t);
  fs.writeFileSync(path.join(dir2, 'build/officers.out.json'), 'not json');
  assert.deepEqual(checkChrome(dir2), { needed: true, cards: true, tents: false, social: false });

  const dir3 = makeFixture(t);
  fs.writeFileSync(path.join(dir3, 'events.json'), '{}');
  assert.deepEqual(checkChrome(dir3), { needed: true, cards: false, tents: true, social: true });

  const dir4 = makeFixture(t);
  fs.writeFileSync(path.join(dir4, 'events.json'), JSON.stringify([{ id: 'EV1', name: 'Bad Date', start: 'not-a-date' }]));
  assert.deepEqual(checkChrome(dir4), { needed: true, cards: false, tents: true, social: true });
});

test('needs-chrome: CLI writes needed=false without --force and needed=true with --force using --root', (t) => {
  const dir = makeFixture(t);
  assert.deepEqual(checkChrome(dir, { force: true }), { needed: true, cards: true, tents: true, social: true });

  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-out-'));
  t.after(() => fs.rmSync(outDir, { recursive: true, force: true }));
  const script = path.resolve(import.meta.dirname, '..', 'needs-chrome.mjs');

  const ghOutClean = path.join(outDir, 'clean.txt');
  const stdoutClean = execFileSync(process.execPath, [script, '--root', dir], {
    env: { ...process.env, GITHUB_OUTPUT: ghOutClean },
    encoding: 'utf8',
  });
  assert.match(stdoutClean, /needed=false cards=false tents=false social=false$/m);
  assert.equal(fs.readFileSync(ghOutClean, 'utf8'), 'needed=false\ncards=false\ntents=false\nsocial=false\n');

  const ghOutForced = path.join(outDir, 'forced.txt');
  const stdoutForced = execFileSync(process.execPath, [script, `--root=${dir}`, '--force'], {
    env: { ...process.env, GITHUB_OUTPUT: ghOutForced },
    encoding: 'utf8',
  });
  assert.match(stdoutForced, /needed=true cards=true tents=true social=true \(forced\)/);
  assert.equal(fs.readFileSync(ghOutForced, 'utf8'), 'needed=true\ncards=true\ntents=true\nsocial=true\n');
});

test('needs-chrome: canonical helpers and parity with render.mjs, tents.mjs, and social.mjs', () => {
  assert.ok(CARD_INPUTS.includes('build/qr.mjs'));
  assert.equal(outName({ name: '  Ada "The Count" Lovelace! ' }), 'APWA_Card_Ada_The_Count_Lovelace.png');
  assert.equal(day('2027-01-22T02:00:00.000Z'), '2027-01-21');
  assert.equal(slug('---Hello, World!--- ' + 'x'.repeat(80)).length, 60);
  assert.equal(
    pdfName({ name: 'APWA Northern Nevada January 2027 Luncheon', start: '2027-01-21T19:30:00.000Z' }),
    '2027-01-21-apwa-northern-nevada-january-2027-luncheon.pdf',
  );

  const buildDir = path.resolve(import.meta.dirname, '..');
  const needsChromeSrc = fs.readFileSync(path.join(buildDir, 'needs-chrome.mjs'), 'utf8');
  const renderSrc = fs.readFileSync(path.join(buildDir, 'render.mjs'), 'utf8');
  const tentsSrc = fs.readFileSync(path.join(buildDir, 'tents.mjs'), 'utf8');
  const socialSrc = fs.readFileSync(path.join(buildDir, 'social.mjs'), 'utf8');

  assert.doesNotMatch(needsChromeSrc, /from\s+['"]puppeteer['"]/);
  assert.match(renderSrc, /from\s+['"]\.\/needs-chrome\.mjs['"]/);
  assert.match(tentsSrc, /from\s+['"]\.\/needs-chrome\.mjs['"]/);
  assert.match(socialSrc, /from\s+['"]\.\/needs-chrome\.mjs['"]/);
  assert.doesNotMatch(renderSrc, /createHash|const outName|build\/render\.hash/);
  assert.doesNotMatch(tentsSrc, /createHash|const pdfName|build\/tents\.hash/);
  assert.doesNotMatch(socialSrc, /createHash|build\/social\.hash/);
});
