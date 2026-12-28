import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The website drafts these the morning after a luncheon (worker/tests/sponsor-thanks.test.mjs). A second maker in the
// Sheet's menu drafted them again, and early for sponsors of luncheons still to come.
test('the Sheet menu no longer drafts sponsor thank-yous, and the wording settings the website reads are still there', () => {
  const cert = readFileSync(new URL('../certificates.gs', import.meta.url), 'utf8');
  assert.doesNotMatch(cert, /spThankDrafts|Draft sponsor thank-you/);
  assert.match(cert, /\['Sponsor thank-you subject', /);
  assert.match(cert, /\['Sponsor thank-you message', /);
});
